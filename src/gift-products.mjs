// Custom products: a product that sells a saved gift (for example a storage pack) instead of App access.
//   Admin  GET  /v1/admin/custom-products                  list with gift, price, sale state and sales
//          POST /v1/admin/custom-products                  create {name, template_id, amount, tax_behavior, reason}
//          POST /v1/admin/custom-products/<id>/price       new price {amount, tax_behavior?, reason} (retry: same body)
//          POST /v1/admin/custom-products/<id>/sale        {enabled, reason}
//          POST /v1/admin/custom-products/<id>/gift        change the saved gift {template_id, reason}
// The Stripe Product and Price are created with idempotency keys (a retry within Stripe's window returns the same object;
// after it, the product is found by metadata). Orders reference Billing's system App ('billing') and record the saved
// gift version; payment delivers that gift (source 'gift_product', origin 'order:<id>'), a full refund revokes it.
import { apiError, noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { stripeClient } from './stripe/adapter.mjs';
import { checkoutCurrency } from './stripe/currency.mjs';
import { createGift, fulfillGift, normalizeComponents } from './gifts.mjs';
import { resolveExpiry } from './gift-library.mjs';

const json = (value, status = 200) => Response.json(value, { status, headers: noStore });
const epoch = () => Math.floor(Date.now() / 1000);
const templatePattern = /^gt_[a-f0-9]{32}$/;
const taxes = ['unspecified', 'inclusive', 'exclusive'];
const validReason = value => typeof value === 'string' && value.trim().length >= 3 && value.length <= 300;
const validAmount = value => Number.isSafeInteger(value) && value >= 100 && value <= 100_000_000;
const IDEMPOTENCY_WINDOW = 23 * 3600;
export const priceCodeFor = productId => 'pack-' + productId;

async function audit(env, actor, action, target, reason, detail) {
  await env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), actor, action, null, target, reason ?? null, detail ? JSON.stringify(detail) : null).run();
}

/** Creates (or finds) the Stripe Product, then the pending price; marks the product live. Safe to call again. */
async function provision(env, productId) {
  const stripe = stripeClient(env);
  if (!stripe) return { error: 'stripe_not_configured', status: 503 };
  const product = await env.DB.prepare(`SELECT p.*, c.pending_amount, c.tax_behavior, c.created_at AS custom_created_at FROM products p
    JOIN custom_products c ON c.product_id = p.product_id WHERE p.product_id = ?`).bind(productId).first();
  if (!product) return { error: 'custom_product_not_found', status: 404 };
  try {
    let stripeProduct = product.stripe_product_id;
    if (!stripeProduct) {
      const found = epoch() - product.custom_created_at > IDEMPOTENCY_WINDOW ? await stripe.findProduct(productId, product.generation) : null;
      const created = found ?? await stripe.createProduct(productId, product.generation, product.name);
      if (!/^prod_/.test(created?.id ?? '') || created.metadata?.aryuki_product_id !== productId) throw new Error('Unexpected Stripe product');
      stripeProduct = created.id;
      await env.DB.prepare('UPDATE products SET stripe_account = ?, stripe_mode = ?, stripe_product_id = ? WHERE product_id = ? AND stripe_product_id IS NULL')
        .bind(env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, stripeProduct, productId).run();
    }
    if (product.pending_amount) {
      const code = priceCodeFor(productId);
      // The next version is stable until the price is recorded, so a retry reuses the same Stripe idempotency key.
      const next = ((await env.DB.prepare('SELECT MAX(version) AS v FROM prices WHERE price_code = ?').bind(code).first())?.v ?? 0) + 1;
      const created = await stripe.createPrice(stripeProduct, productId, product.generation, next, checkoutCurrency, product.pending_amount, product.tax_behavior);
      if (!/^price_/.test(created?.id ?? '') || created.unit_amount !== product.pending_amount || created.currency !== checkoutCurrency) throw new Error('Unexpected Stripe price');
      await env.DB.batch([
        env.DB.prepare('UPDATE prices SET active = 0 WHERE price_code = ? AND active = 1').bind(code),
        env.DB.prepare(`INSERT INTO prices (price_code,version,product_id,product_generation,currency,unit_amount,billing_interval,stripe_account,stripe_mode,stripe_price_id,active)
          VALUES (?,?,?,?,?,?,NULL,?,?,?,1) ON CONFLICT(price_code,version) DO UPDATE SET active = 1`)
          .bind(code, next, productId, product.generation, checkoutCurrency, product.pending_amount, env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, created.id),
        env.DB.prepare('UPDATE custom_products SET pending_amount = NULL, updated_at = unixepoch() WHERE product_id = ?').bind(productId),
      ]);
    }
    await env.DB.prepare(`UPDATE products SET state = 'live' WHERE product_id = ? AND state = 'draft'
      AND EXISTS (SELECT 1 FROM prices WHERE product_id = products.product_id AND active = 1)`).bind(productId).run();
    return { state: 'live' };
  } catch {
    return { error: 'stripe_provisioning_pending', status: 503 };
  }
}

async function templateActive(env, templateId) {
  if (!templatePattern.test(templateId ?? '')) return false;
  const row = await env.DB.prepare('SELECT state FROM gift_templates WHERE template_id = ?').bind(templateId).first();
  return row?.state === 'active';
}

async function list(env) {
  const { results } = await env.DB.prepare(`SELECT p.product_id, p.name, p.state, p.sale_enabled, c.gift_template_id, c.tax_behavior, c.pending_amount,
      t.name AS template_name, t.current_version AS template_version, r.unit_amount, r.currency,
      (SELECT count(*) FROM orders o WHERE o.product_id = p.product_id AND o.payment_status = 'paid') AS sold
    FROM custom_products c JOIN products p ON p.product_id = c.product_id LEFT JOIN gift_templates t ON t.template_id = c.gift_template_id
    LEFT JOIN prices r ON r.product_id = p.product_id AND r.active = 1 ORDER BY p.name LIMIT 200`).bind().all();
  return json({ items: results });
}

async function create(env, principal, body) {
  if (typeof body?.name !== 'string' || !body.name.trim() || body.name.trim().length > 80) return apiError('invalid_product_name', 400);
  if (!validReason(body.reason)) return apiError('reason_required', 400);
  if (!await templateActive(env, body.template_id)) return apiError('gift_template_not_found', 404);
  if (!validAmount(body.amount)) return apiError('invalid_price_amount', 400);
  if (!taxes.includes(body.tax_behavior ?? 'unspecified')) return apiError('invalid_tax_behavior', 400);
  const productId = 'bundle_' + crypto.randomUUID().replaceAll('-', '');
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO products (product_id, app_id, name, kind, generation, state, sale_enabled) VALUES (?, 'billing', ?, 'gift_bundle', 1, 'draft', 1)`)
      .bind(productId, body.name.trim()),
    env.DB.prepare('INSERT INTO custom_products (product_id, gift_template_id, tax_behavior, pending_amount, created_by) VALUES (?, ?, ?, ?, ?)')
      .bind(productId, body.template_id, body.tax_behavior ?? 'unspecified', body.amount, principal.userUuid),
  ]);
  await audit(env, principal.userUuid, 'custom_product.create', productId, body.reason.trim(), { template_id: body.template_id, amount: body.amount, currency: checkoutCurrency });
  const result = await provision(env, productId);
  return json({ product_id: productId, ...result }, result.error ? 202 : 201);
}

async function change(env, principal, productId, action, body) {
  if (!validReason(body?.reason)) return apiError('reason_required', 400);
  const row = await env.DB.prepare('SELECT c.*, p.state FROM custom_products c JOIN products p ON p.product_id = c.product_id WHERE c.product_id = ?').bind(productId).first();
  if (!row) return apiError('custom_product_not_found', 404);
  if (action === 'price') {
    if (!validAmount(body.amount)) return apiError('invalid_price_amount', 400);
    const tax = body.tax_behavior ?? row.tax_behavior;
    if (!taxes.includes(tax)) return apiError('invalid_tax_behavior', 400);
    // A different pending price replaces an unconfirmed one; the same body retries it.
    await env.DB.prepare('UPDATE custom_products SET pending_amount = ?, tax_behavior = ?, updated_at = unixepoch() WHERE product_id = ?').bind(body.amount, tax, productId).run();
    await audit(env, principal.userUuid, 'custom_product.price', productId, body.reason.trim(), { amount: body.amount, tax_behavior: tax });
    const result = await provision(env, productId);
    return result.error ? apiError(result.error, result.status) : json({ product_id: productId, ...result });
  }
  if (action === 'sale') {
    if (typeof body.enabled !== 'boolean') return apiError('invalid_sale_state', 400);
    await env.DB.prepare('UPDATE products SET sale_enabled = ? WHERE product_id = ?').bind(body.enabled ? 1 : 0, productId).run();
    await audit(env, principal.userUuid, 'custom_product.sale', productId, body.reason.trim(), { enabled: body.enabled });
    return json({ product_id: productId, sale_enabled: body.enabled });
  }
  if (action === 'gift') {
    if (!await templateActive(env, body.template_id)) return apiError('gift_template_not_found', 404);
    await env.DB.prepare('UPDATE custom_products SET gift_template_id = ?, updated_at = unixepoch() WHERE product_id = ?').bind(body.template_id, productId).run();
    await audit(env, principal.userUuid, 'custom_product.gift', productId, body.reason.trim(), { template_id: body.template_id });
    return json({ product_id: productId, gift_template_id: body.template_id });
  }
  return apiError('not_found', 404);
}

export async function customProductsAdmin(path, request, env, principal) {
  const match = /^\/v1\/admin\/custom-products(?:\/(bundle_[a-f0-9]{32})\/(price|sale|gift))?$/.exec(path);
  if (!match) return apiError('not_found', 404);
  if (request.method === 'GET') return match[1] ? apiError('method_not_allowed', 405) : list(env);
  if (request.method !== 'POST') return apiError('method_not_allowed', 405);
  const body = await readJsonBody(request, 4096);
  return match[1] ? change(env, principal, match[1], match[2], body) : create(env, principal, body);
}

/** Gives the gift of a paid custom product order (idempotent per order) and records the fulfilment. */
export async function deliverBundle(env, orderId) {
  const order = await env.DB.prepare(`SELECT o.*, p.name AS product_name FROM orders o JOIN products p ON p.product_id = o.product_id
    WHERE o.order_id = ? AND o.payment_status = 'paid' AND o.gift_template_id IS NOT NULL`).bind(orderId).first();
  if (!order) return null;
  const template = await env.DB.prepare(`SELECT v.components_json, v.version FROM gift_template_versions v WHERE v.template_id = ? AND v.version = ?`)
    .bind(order.gift_template_id, order.gift_template_version).first();
  if (!template) throw new Error('gift_template_not_found');
  const normalized = await normalizeComponents(env, resolveExpiry(JSON.parse(template.components_json)), epoch());
  if (normalized.error) throw new Error(normalized.error);
  const created = await createGift(env, { commandKey: 'product:' + orderId, targetUuid: order.user_uuid, operator: 'gift_product',
    reason: 'Purchase: ' + order.product_name, components: normalized.components, source: 'gift_product',
    meta: { templateId: order.gift_template_id, templateVersion: template.version, originRef: 'order:' + orderId } });
  if (created.conflict) throw new Error('idempotency_conflict');
  const gift = await fulfillGift(env, created.giftId);
  if (gift?.state === 'fulfilled' || gift?.state === 'revoked') {
    await env.DB.prepare(`UPDATE orders SET fulfillment_status = 'fulfilled', updated_at = unixepoch() WHERE order_id = ? AND fulfillment_status <> 'fulfilled'`).bind(orderId).run();
  }
  return gift;
}

/** Scheduled: paid custom product orders whose gift is not fully given yet. */
export async function retryBundleDeliveries(env, limit = 10) {
  const { results } = await env.DB.prepare(`SELECT order_id FROM orders WHERE gift_template_id IS NOT NULL AND payment_status = 'paid'
    AND fulfillment_status = 'pending' AND updated_at < unixepoch() - 60 LIMIT ?`).bind(limit).all();
  for (const row of results) { try { await deliverBundle(env, row.order_id); } catch { /* Next run. */ } }
}
