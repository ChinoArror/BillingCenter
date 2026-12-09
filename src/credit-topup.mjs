// AI credit top-up (plan Phase 2): one product; the customer chooses the amount, HKD 30-500 in whole dollars; credits =
// amount x the rate the owner sets; valid one year; generally not refundable (an administrator can override, audited).
// Credits are US dollars (1 credit = US$1 = 1,000,000 units): the rate is credit units per HK$1, for example 128205.
//   Admin  GET  /v1/admin/credit-topup   settings, Stripe product state, sales
//          POST /v1/admin/credit-topup   {enabled, units_per_hkd, reason}; turning it on sets up the Stripe Product
// Checkout sends Stripe a price for that session (price_data on the top-up product); the order records the credits and
// rate quoted. Payment grants one credit lot 'topup:<order>' (idempotent), expiring a year after payment. A full refund
// withdraws what is left of it.
import { apiError, noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { stripeClient } from './stripe/adapter.mjs';
import { checkoutCurrency } from './stripe/currency.mjs';
import { userQuotaCall } from './quota/user-quota.mjs';
import { trackQuotaSubject } from './quota/project.mjs';

export const TOPUP_PRODUCT = 'credit-topup';
export const TOPUP_MIN = 30;
export const TOPUP_MAX = 500;
export const TOPUP_VALIDITY_DAYS = 365;
const json = (value, status = 200) => Response.json(value, { status, headers: noStore });
const validReason = value => typeof value === 'string' && value.trim().length >= 3 && value.length <= 300;
const lotId = orderId => 'topup:' + orderId;

async function quota(env, userUuid, route, body) {
  const response = await userQuotaCall(env, userUuid, route, body);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.code || 'quota_operation_failed');
  return data;
}

/** The live top-up offer for the store, or null while it is off, has no rate, or isn't set up on Stripe. */
export async function topupOffer(env) {
  if (checkoutCurrency !== 'hkd') return null;
  let row = null;
  // Any problem reading the offer hides it; the rest of the catalog still loads.
  try { row = await env.DB.prepare(`SELECT s.credits_per_hkd FROM credit_topup_settings s JOIN products p ON p.product_id = ?
    WHERE s.singleton = 1 AND s.enabled = 1 AND s.credits_per_hkd IS NOT NULL AND p.kind = 'credit_topup' AND p.state = 'live'
    AND p.sale_enabled = 1 AND p.stripe_account = ? AND p.stripe_mode = ?`).bind(TOPUP_PRODUCT, env.STRIPE_ACCOUNT_ID ?? '', env.STRIPE_WEBHOOK_MODE ?? '').first(); } catch { row = null; }
  return row ? { currency: 'hkd', min: TOPUP_MIN, max: TOPUP_MAX, units_per_hkd: row.credits_per_hkd, units_per_credit: 1_000_000, validity_days: TOPUP_VALIDITY_DAYS } : null;
}

/** Grants the credits of a paid top-up once; marks the order fulfilled. Safe to call again. */
export async function deliverTopup(env, orderId) {
  const order = await env.DB.prepare(`SELECT order_id, user_uuid, topup_credits, updated_at FROM orders WHERE order_id = ? AND payment_status = 'paid'
    AND topup_credits IS NOT NULL AND fulfillment_status <> 'fulfilled'`).bind(orderId).first();
  if (!order) return false;
  await trackQuotaSubject(env, order.user_uuid);
  await quota(env, order.user_uuid, 'credits', { id: lotId(orderId), units: order.topup_credits, expires_at: order.updated_at + TOPUP_VALIDITY_DAYS * 86400 });
  await env.DB.prepare(`UPDATE orders SET fulfillment_status = 'fulfilled', updated_at = unixepoch() WHERE order_id = ? AND fulfillment_status <> 'fulfilled'`).bind(orderId).run();
  return true;
}

/** Paid top-ups whose credits were not granted yet (for example after a quota service error). */
export async function retryTopupDeliveries(env, limit = 10) {
  const { results } = await env.DB.prepare(`SELECT order_id FROM orders WHERE topup_credits IS NOT NULL AND payment_status = 'paid'
    AND fulfillment_status = 'pending' AND updated_at < unixepoch() - 60 LIMIT ?`).bind(limit).all();
  for (const row of results) { try { await deliverTopup(env, row.order_id); } catch { /* Next run. */ } }
}

/** A fully refunded top-up: withdraw what is left of its credits (what was used stays used). */
export async function revokeTopupCredits(env, orderId) {
  const order = await env.DB.prepare('SELECT user_uuid, topup_credits FROM orders WHERE order_id = ? AND topup_credits IS NOT NULL').bind(orderId).first();
  if (!order) return null;
  return quota(env, order.user_uuid, 'credits-revoke', { id: lotId(orderId), preview: false }).catch(() => null);
}

// ---- administration ----
async function audit(env, actor, action, reason, detail) {
  await env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), actor, action, null, TOPUP_PRODUCT, reason ?? null, detail ? JSON.stringify(detail) : null).run();
}

async function view(env) {
  const settings = await env.DB.prepare('SELECT enabled, credits_per_hkd, updated_by, updated_at FROM credit_topup_settings WHERE singleton = 1').first();
  const product = await env.DB.prepare('SELECT state, stripe_product_id, stripe_account, stripe_mode FROM products WHERE product_id = ?').bind(TOPUP_PRODUCT).first();
  const sales = await env.DB.prepare(`SELECT count(*) AS orders, COALESCE(SUM(unit_amount), 0) AS amount, COALESCE(SUM(topup_credits), 0) AS credits
    FROM orders WHERE product_id = ? AND payment_status = 'paid'`).bind(TOPUP_PRODUCT).first();
  return {
    enabled: settings?.enabled === 1, units_per_hkd: settings?.credits_per_hkd ?? null, updated_by: settings?.updated_by ?? null, updated_at: settings?.updated_at ?? null,
    stripe: product?.stripe_product_id && product.stripe_account === env.STRIPE_ACCOUNT_ID && product.stripe_mode === env.STRIPE_WEBHOOK_MODE ? 'ready' : 'not_set_up',
    currency: 'hkd', min: TOPUP_MIN, max: TOPUP_MAX, validity_days: TOPUP_VALIDITY_DAYS, live: Boolean(await topupOffer(env)),
    sales: { orders: sales?.orders ?? 0, amount: sales?.amount ?? 0, credits: sales?.credits ?? 0 },
  };
}

/** Creates the product row and its Stripe Product once (found by metadata after Stripe's idempotency window). */
async function provision(env, stripe) {
  if (!stripe) return 'stripe_not_configured';
  await env.DB.prepare(`INSERT INTO products (product_id, app_id, name, kind, generation, state, sale_enabled) VALUES (?, 'billing', 'AI credits', 'credit_topup', 1, 'draft', 1)
    ON CONFLICT(product_id) DO NOTHING`).bind(TOPUP_PRODUCT).run();
  const product = await env.DB.prepare('SELECT * FROM products WHERE product_id = ?').bind(TOPUP_PRODUCT).first();
  if (product.stripe_product_id && product.stripe_account === env.STRIPE_ACCOUNT_ID && product.stripe_mode === env.STRIPE_WEBHOOK_MODE) {
    await env.DB.prepare(`UPDATE products SET state = 'live' WHERE product_id = ? AND state = 'draft'`).bind(TOPUP_PRODUCT).run();
    return null;
  }
  try {
    const created = await stripe.findProduct(TOPUP_PRODUCT, product.generation) ?? await stripe.createProduct(TOPUP_PRODUCT, product.generation, 'AI credits');
    if (!/^prod_/.test(created?.id ?? '') || created.metadata?.aryuki_product_id !== TOPUP_PRODUCT) throw new Error('Unexpected Stripe product');
    await env.DB.prepare(`UPDATE products SET stripe_account = ?, stripe_mode = ?, stripe_product_id = ?, state = 'live' WHERE product_id = ?`)
      .bind(env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, created.id, TOPUP_PRODUCT).run();
    return null;
  } catch {
    return 'stripe_provisioning_pending';
  }
}

export async function creditTopupAdmin(request, env, principal, stripe = stripeClient(env)) {
  if (request.method === 'GET') return json(await view(env));
  if (request.method !== 'POST') return apiError('method_not_allowed', 405);
  const body = await readJsonBody(request, 2048);
  if (!validReason(body?.reason)) return apiError('reason_required', 400);
  if (typeof body?.enabled !== 'boolean') return apiError('invalid_topup_settings', 400);
  const rate = body.units_per_hkd ?? null;
  if (rate !== null && !(Number.isSafeInteger(rate) && rate >= 1 && rate <= 1_000_000)) return apiError('invalid_topup_rate', 400);
  if (body.enabled && rate === null) return apiError('topup_rate_required', 400);
  if (body.enabled) {
    const problem = await provision(env, stripe);
    if (problem) return apiError(problem, 503);
  }
  const before = await env.DB.prepare('SELECT enabled, credits_per_hkd FROM credit_topup_settings WHERE singleton = 1').first();
  await env.DB.prepare('UPDATE credit_topup_settings SET enabled = ?, credits_per_hkd = ?, updated_by = ?, updated_at = unixepoch() WHERE singleton = 1')
    .bind(body.enabled ? 1 : 0, rate, principal.userUuid).run();
  await audit(env, principal.userUuid, 'credit_topup.update', body.reason.trim(),
    { before: { enabled: before?.enabled === 1, units_per_hkd: before?.credits_per_hkd ?? null }, after: { enabled: body.enabled, units_per_hkd: rate } });
  return json(await view(env));
}
