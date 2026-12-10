// Per-App subscription offerings (owner decision 2026-12-06): administrators configure plans, monthly
import { recordInvoiceReceipt } from './receipts.mjs';
import { triggerEventStatement } from './gift-rules.mjs';
// and annual prices, entitlement rules and policies for each subscription-model App in AdminDash.
// Billing stays the price authority; Stripe Products/Prices are projections created through durable,
// idempotent calls. Access is granted once per paid invoice line, never from a return URL.
import { accountPrincipal, apiError, noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { requireRecentLogin, requireScope } from './operations.mjs';
import { stripeClient } from './stripe/adapter.mjs';
import { checkoutCurrency } from './stripe/currency.mjs';
import { changeOptions } from './plan-changes.mjs';
import { markPlanForRecompute, planAllowance, resumeAiAllowances, syncAiAllowance, validAllowance } from './ai-allowance.mjs';

const json = (value, status = 200) => Response.json(value, { status, headers: noStore });
const epoch = () => Math.floor(Date.now() / 1000);
const validReason = value => typeof value === 'string' && value.trim().length >= 3 && value.length <= 300;
const planIdPattern = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const planCodePattern = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const intervals = ['month', 'year'];
const groups = ['app', 'ai', 'storage'];
const MAX_STORAGE_BYTES = 100 * 1024 ** 4; // 100 TB
const IDEMPOTENCY_WINDOW = 23 * 3600;
export const subscriptionEvents = new Set(['customer.subscription.created', 'customer.subscription.updated',
  'customer.subscription.deleted', 'invoice.paid', 'invoice.payment_failed']);
const liveStatuses = new Set(['active', 'trialing', 'past_due', 'incomplete']);

const productIdFor = planId => 'sub_' + planId;
const priceCodeFor = (planId, interval) => `sub-${planId}-${interval}`;

// --- Webhook filter -------------------------------------------------------------------------------

function invoiceSubscriptionId(invoice) {
  const id = invoice?.parent?.subscription_details?.subscription ?? invoice?.subscription;
  return typeof id === 'string' ? id : id?.id ?? null;
}

export function subscriptionEventObject(event) {
  if (!subscriptionEvents.has(event?.type)) return false;
  const object = event.data?.object;
  if (event.type.startsWith('customer.subscription.')) {
    return object?.object === 'subscription' && object.metadata?.aryuki_service === 'billing' && /^sub_[A-Za-z0-9_]{1,125}$/.test(object.id ?? '');
  }
  return object?.object === 'invoice' && /^in_[A-Za-z0-9_]{1,125}$/.test(object.id ?? '') && /^sub_/.test(invoiceSubscriptionId(object) ?? '');
}

// --- Admin: plans, prices, state ------------------------------------------------------------------

async function audit(env, actor, action, planId, reason, snapshot) {
  await env.DB.batch([
    env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,target,reason,detail_json) VALUES (?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), actor, action, planId, reason, JSON.stringify(snapshot)),
    env.DB.prepare('INSERT INTO subscription_plan_audit (plan_id,version,actor,action,snapshot_json) VALUES (?,?,?,?,?)')
      .bind(planId, snapshot.version ?? 0, actor, action, JSON.stringify(snapshot)),
  ]);
}

async function latestPrices(env, planId) {
  const { results } = await env.DB.prepare(`SELECT * FROM subscription_plan_prices p WHERE plan_id=? AND version =
    (SELECT MAX(version) FROM subscription_plan_prices i WHERE i.plan_id=p.plan_id AND i.interval=p.interval) ORDER BY interval`).bind(planId).all();
  return results;
}

async function listPlans(env, params) {
  const app = params.get('app_id');
  const { results } = await env.DB.prepare(`SELECT s.*, a.access_model, a.status AS app_status, p.state AS product_state, p.sale_enabled,
      (SELECT COUNT(*) FROM subscriptions x WHERE x.plan_id=s.plan_id AND x.status IN ('active','trialing','past_due')) AS active_subscribers
    FROM subscription_plans s JOIN registered_apps a ON a.app_id=s.app_id LEFT JOIN products p ON p.product_id=s.product_id
    WHERE (? IS NULL OR s.app_id=?) ORDER BY s.app_id, s.position, s.plan_code LIMIT 300`).bind(app, app).all();
  const items = [];
  for (const row of results) {
    const prices = await latestPrices(env, row.plan_id);
    const { results: live } = await env.DB.prepare(`SELECT billing_interval, version, unit_amount, currency, stripe_price_id IS NOT NULL AS synced
      FROM prices WHERE product_id=? AND active=1`).bind(productIdFor(row.plan_id)).all();
    items.push({ ...row, sale_enabled: row.sale_enabled === null ? null : row.sale_enabled === 1,
      entitlement: JSON.parse(row.entitlement_json), policy: JSON.parse(row.policy_json), entitlement_json: undefined, policy_json: undefined,
      prices, live_prices: live, readiness: readiness(row, prices) });
  }
  const { results: apps } = await env.DB.prepare(`SELECT app_id, access_model, status FROM registered_apps
    WHERE access_model='subscription' AND app_id<>'billing' ORDER BY app_id`).bind().all();
  return json({ items, subscription_apps: apps, checkout_currency: checkoutCurrency, stripe_configured: Boolean(stripeClient(env)) });
}

// An offering may go on sale only when its commercial configuration is complete.
function readiness(plan, prices) {
  const missing = [];
  if ((plan.plan_group ?? 'app') === 'app' && plan.access_model !== 'subscription') missing.push('app_not_subscription_model');
  if (plan.plan_group === 'ai' && !JSON.parse(plan.entitlement_json || '{}').ai_allowance) missing.push('ai_allowance_required');
  if (plan.plan_group === 'storage' && !JSON.parse(plan.entitlement_json || '{}').storage_bytes) missing.push('storage_size_required');
  if (plan.app_status !== 'active') missing.push('app_not_active');
  if (!prices.some(price => price.enabled === 1)) missing.push('no_enabled_price');
  if (!plan.name?.trim()) missing.push('name_required');
  return { ready: missing.length === 0, missing };
}

function validEntitlement(value, group = 'app') {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  if (value.ai_tier !== undefined) {
    if (typeof value.ai_tier !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(value.ai_tier)) return null;
    out.ai_tier = value.ai_tier;
  }
  // AI allowances belong to AI tiers only (per-App AI allowances are retired); storage capacity to storage plans only.
  if (value.ai_allowance !== undefined && value.ai_allowance !== null && group === 'storage') return null;
  if (value.storage_bytes !== undefined) {
    if (group !== 'storage' || !Number.isSafeInteger(value.storage_bytes) || value.storage_bytes <= 0 || value.storage_bytes > MAX_STORAGE_BYTES) return null;
    out.storage_bytes = value.storage_bytes;
  }
  if (value.ai_allowance !== undefined) {
    // 5-hour and weekly allowance in micro-dollars of AI usage; omitted or 0/0 means the plan includes no AI allowance.
    const allowance = validAllowance(value.ai_allowance);
    if (allowance === null) return null;
    if (allowance) out.ai_allowance = allowance;
  }
  if (value.features !== undefined) {
    if (!Array.isArray(value.features) || value.features.length > 20 || value.features.some(item => typeof item !== 'string' || item.length > 80)) return null;
    out.features = value.features.map(item => item.trim()).filter(Boolean);
  }
  return out;
}

async function savePlan(env, principal, body) {
  if (!body || !validReason(body.reason)) return apiError('audit_reason_required', 400);
  const group = body?.plan_group ?? 'app';
  if (!groups.includes(group)) return apiError('invalid_subscription_plan', 400);
  const entitlement = validEntitlement(body?.entitlement, group);
  if (typeof body.plan_id !== 'string' || !planIdPattern.test(body.plan_id) || typeof body.app_id !== 'string'
      || typeof body.plan_code !== 'string' || !planCodePattern.test(body.plan_code)
      || typeof body.name !== 'string' || !body.name.trim() || body.name.length > 80
      || (body.description !== undefined && (typeof body.description !== 'string' || body.description.length > 500))
      || !Number.isSafeInteger(body.grace_days ?? 3) || (body.grace_days ?? 3) < 0 || (body.grace_days ?? 3) > 30
      || !Number.isSafeInteger(body.position ?? 0) || !entitlement || !Number.isSafeInteger(body.expected_version)) {
    return apiError('invalid_subscription_plan', 400);
  }
  // Platform plans (AI tiers, storage) belong to Billing's system App; App plans to a subscription-model App.
  if (group === 'app') {
    const app = await env.DB.prepare("SELECT access_model FROM registered_apps WHERE app_id=? AND app_id<>'billing'").bind(body.app_id).first();
    if (!app) return apiError('app_not_found', 404);
    if (app.access_model !== 'subscription') return apiError('app_not_subscription_model', 409);
  } else if (body.app_id !== 'billing') return apiError('invalid_subscription_plan', 400);
  const existing = await env.DB.prepare('SELECT * FROM subscription_plans WHERE plan_id=?').bind(body.plan_id).first();
  if (existing && (existing.plan_group ?? 'app') !== group) return apiError('plan_group_immutable', 409);
  // An App plan that already had an AI allowance keeps it when edited (existing subscribers); new ones can't add one.
  if (group === 'app' && entitlement.ai_allowance && !planAllowance(existing?.entitlement_json)) return apiError('ai_allowance_platform_only', 409);
  const policy = JSON.stringify(group === 'app' ? { cancellation: 'period_end', one_active_per_app: true } : { cancellation: 'period_end', one_active_per_group: group });
  const at = epoch();
  try {
    if (!existing) {
      if (body.expected_version !== 0) return apiError('plan_version_conflict', 409);
      await env.DB.prepare(`INSERT INTO subscription_plans (plan_id,app_id,plan_code,name,description,version,state,grace_days,entitlement_json,
        policy_json,position,created_by,updated_by,created_at,updated_at,plan_group) VALUES (?,?,?,?,?,1,'draft',?,?,?,?,?,?,?,?,?)`)
        .bind(body.plan_id, body.app_id, body.plan_code, body.name.trim(), (body.description ?? '').trim(), body.grace_days ?? 3,
          JSON.stringify(entitlement), policy, body.position ?? 0, principal.userUuid, principal.userUuid, at, at, group).run();
    } else {
      if (existing.app_id !== body.app_id || existing.plan_code !== body.plan_code) return apiError('plan_identity_immutable', 409);
      if (existing.state === 'retired') return apiError('plan_retired', 409);
      const changed = await env.DB.prepare(`UPDATE subscription_plans SET name=?, description=?, grace_days=?, entitlement_json=?, position=?,
        version=version+1, updated_by=?, updated_at=? WHERE plan_id=? AND version=?`)
        .bind(body.name.trim(), (body.description ?? '').trim(), body.grace_days ?? 3, JSON.stringify(entitlement), body.position ?? 0,
          principal.userUuid, at, body.plan_id, body.expected_version).run();
      if (!Number(changed.meta?.changes || 0)) return apiError('plan_version_conflict', 409);
    }
  } catch { return apiError('plan_conflict', 409); }
  const saved = await env.DB.prepare('SELECT * FROM subscription_plans WHERE plan_id=?').bind(body.plan_id).first();
  // A changed allowance applies to subscribers right away (fixed windows are kept; remaining = new limit - used). Up to
  // 500 are updated before answering; any beyond that continue in the scheduled recompute.
  if (existing && JSON.stringify(planAllowance(existing.entitlement_json)) !== JSON.stringify(planAllowance(saved.entitlement_json))) {
    await markPlanForRecompute(env, body.plan_id);
    for (let round = 0; round < 10; round++) {
      const done = await resumeAiAllowances(env, 50).catch(() => []);
      if (done.length < 50) break;
    }
  }
  await audit(env, principal.userUuid, existing ? 'subscription_plan.update' : 'subscription_plan.create', body.plan_id, body.reason.trim(), saved);
  // Name changes reach Stripe on the next sync; prices are unaffected.
  return json({ plan_id: saved.plan_id, version: saved.version, state: saved.state }, existing ? 200 : 201);
}

async function savePrice(env, principal, planId, body) {
  if (!body || !validReason(body.reason)) return apiError('audit_reason_required', 400);
  if (!intervals.includes(body.interval) || body.currency !== checkoutCurrency || !Number.isSafeInteger(body.unit_amount)
      || body.unit_amount <= 0 || body.unit_amount > 100_000_000 || !['unspecified','inclusive','exclusive'].includes(body.tax_behavior)
      || typeof body.enabled !== 'boolean' || !Number.isSafeInteger(body.expected_version) || body.expected_version < 0) {
    return apiError('invalid_subscription_price', 400);
  }
  const plan = await env.DB.prepare('SELECT * FROM subscription_plans WHERE plan_id=?').bind(planId).first();
  if (!plan) return apiError('plan_not_found', 404);
  if (plan.state === 'retired') return apiError('plan_retired', 409);
  const latest = await env.DB.prepare('SELECT MAX(version) AS v FROM subscription_plan_prices WHERE plan_id=? AND interval=?').bind(planId, body.interval).first();
  if ((latest?.v ?? 0) !== body.expected_version) return apiError('price_version_conflict', 409);
  const version = body.expected_version + 1;
  try {
    await env.DB.prepare(`INSERT INTO subscription_plan_prices (plan_id,interval,version,currency,unit_amount,tax_behavior,enabled,created_by,reason)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(planId, body.interval, version, body.currency, body.unit_amount, body.tax_behavior,
      Number(body.enabled), principal.userUuid, body.reason.trim()).run();
  } catch { return apiError('price_version_conflict', 409); }
  await audit(env, principal.userUuid, 'subscription_plan.price', planId, body.reason.trim(),
    { version: plan.version, interval: body.interval, price_version: version, currency: body.currency, unit_amount: body.unit_amount,
      tax_behavior: body.tax_behavior, enabled: body.enabled });
  // An offering already on sale picks up the new price immediately; existing subscribers keep their
  // current Stripe price (Stripe never moves existing subscriptions to a new Price on its own).
  const sync = plan.state === 'active' ? await syncPlan(env, planId) : { state: 'not_synced' };
  return json({ plan_id: planId, interval: body.interval, version, sync }, 201);
}

// Projects the plan into Stripe: one Product per plan, one recurring Price per enabled interval and
// price version. Every create call uses an idempotency key derived from durable local identifiers.
export async function syncPlan(env, planId) {
  const plan = await env.DB.prepare('SELECT * FROM subscription_plans WHERE plan_id=?').bind(planId).first();
  if (!plan) return { error: 'plan_not_found' };
  const stripe = stripeClient(env);
  const fail = async (state, error) => {
    await env.DB.prepare('UPDATE subscription_plans SET sync_state=?, sync_error=? WHERE plan_id=?').bind(state, error, planId).run();
    return { state, error };
  };
  if (!stripe) return fail('configuration_required', 'stripe_not_configured');
  const productId = productIdFor(planId);
  await env.DB.prepare(`INSERT INTO products (product_id,app_id,name,description,kind,generation,state,sale_enabled)
    VALUES (?,?,?,?,'subscription_plan',1,'draft',1) ON CONFLICT(product_id) DO UPDATE SET name=excluded.name, description=excluded.description`)
    .bind(productId, plan.app_id, plan.name, plan.description).run();
  await env.DB.prepare('UPDATE subscription_plans SET product_id=? WHERE plan_id=?').bind(productId, planId).run();
  const product = await env.DB.prepare('SELECT * FROM products WHERE product_id=?').bind(productId).first();
  let stripeProduct = product.stripe_product_id;
  try {
    if (!stripeProduct) {
      if (plan.sync_dispatched_at && epoch() - plan.sync_dispatched_at > IDEMPOTENCY_WINDOW) {
        const found = await stripe.findProduct(productId, product.generation);
        if (!found) return fail('reconciliation_required', 'product_dispatch_unresolved');
        stripeProduct = found.id;
      } else {
        if (!plan.sync_dispatched_at) await env.DB.prepare('UPDATE subscription_plans SET sync_dispatched_at=? WHERE plan_id=?').bind(epoch(), planId).run();
        const created = await stripe.createProduct(productId, product.generation, plan.name);
        if (!/^prod_/.test(created?.id ?? '') || created.metadata?.aryuki_product_id !== productId) throw new Error('Unexpected Stripe product');
        stripeProduct = created.id;
      }
      await env.DB.prepare(`UPDATE products SET stripe_account=?, stripe_mode=?, stripe_product_id=?, state='live' WHERE product_id=?`)
        .bind(env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, stripeProduct, productId).run();
    }
    for (const decision of await latestPrices(env, planId)) {
      const priceCode = priceCodeFor(planId, decision.interval);
      const ref = `plan:${planId}:${decision.interval}:v${decision.version}`;
      const active = await env.DB.prepare('SELECT * FROM prices WHERE price_code=? AND active=1').bind(priceCode).first();
      if (!decision.enabled) {
        if (active) {
          await env.DB.prepare('UPDATE prices SET active=0 WHERE price_code=? AND active=1').bind(priceCode).run();
          try { await stripe.archivePrice(active.stripe_price_id); } catch { /* Local price is already off sale. */ }
        }
        continue;
      }
      if (active?.pricing_ref === ref) continue;
      const next = ((await env.DB.prepare('SELECT MAX(version) AS v FROM prices WHERE price_code=?').bind(priceCode).first())?.v ?? 0) + 1;
      const created = await stripe.createRecurringPrice(stripeProduct, productId, product.generation, priceCode, next, decision.interval,
        decision.currency, decision.unit_amount, decision.tax_behavior);
      if (!/^price_/.test(created?.id ?? '') || created.unit_amount !== decision.unit_amount || created.currency !== decision.currency
          || created.recurring?.interval !== decision.interval) throw new Error('Unexpected Stripe price');
      await env.DB.batch([
        env.DB.prepare('UPDATE prices SET active=0 WHERE price_code=? AND active=1').bind(priceCode),
        env.DB.prepare(`INSERT INTO prices (price_code,version,product_id,product_generation,currency,unit_amount,billing_interval,
          stripe_account,stripe_mode,stripe_price_id,active,pricing_ref) VALUES (?,?,?,?,?,?,?,?,?,?,1,?)
          ON CONFLICT(price_code,version) DO UPDATE SET active=1`)
          .bind(priceCode, next, productId, product.generation, decision.currency, decision.unit_amount, decision.interval,
            env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, created.id, ref),
      ]);
      // Archive the superseded Stripe price so it cannot be sold again; existing subscriptions keep it.
      if (active) { try { await stripe.archivePrice(active.stripe_price_id); } catch { /* Retried by the next sync. */ } }
    }
    await env.DB.prepare("UPDATE subscription_plans SET sync_state='synced', sync_error=NULL WHERE plan_id=?").bind(planId).run();
    return { state: 'synced', stripe_product_id: stripeProduct };
  } catch {
    return fail('pending', 'stripe_sync_pending');
  }
}

async function changeState(env, principal, planId, body) {
  if (!body || !validReason(body.reason)) return apiError('audit_reason_required', 400);
  if (!['active','disabled','retired'].includes(body.state)) return apiError('invalid_plan_state', 400);
  const plan = await env.DB.prepare(`SELECT s.*, a.access_model, a.status AS app_status FROM subscription_plans s
    JOIN registered_apps a ON a.app_id=s.app_id WHERE plan_id=?`).bind(planId).first();
  if (!plan) return apiError('plan_not_found', 404);
  if (plan.state === 'retired') return apiError('plan_retired', 409);
  if (body.state === 'active') {
    const check = readiness(plan, await latestPrices(env, planId));
    if (!check.ready) return json({ code: 'plan_configuration_incomplete', missing: check.missing }, 409);
    const sync = await syncPlan(env, planId);
    if (sync.state !== 'synced') return json({ code: 'plan_sync_incomplete', sync }, 503);
    const live = await env.DB.prepare('SELECT COUNT(*) AS n FROM prices WHERE product_id=? AND active=1').bind(productIdFor(planId)).first();
    if (!live.n) return json({ code: 'plan_configuration_incomplete', missing: ['no_enabled_price'] }, 409);
  }
  if (body.state === 'retired') {
    // Retirement stops new sales; existing subscriptions are preserved and continue until cancelled.
    const stripe = stripeClient(env);
    const { results } = await env.DB.prepare('SELECT stripe_price_id FROM prices WHERE product_id=? AND active=1').bind(productIdFor(planId)).all();
    await env.DB.prepare('UPDATE prices SET active=0 WHERE product_id=?').bind(productIdFor(planId)).run();
    if (stripe) {
      for (const price of results) { try { await stripe.archivePrice(price.stripe_price_id); } catch { /* best effort */ } }
      const product = await env.DB.prepare('SELECT stripe_product_id FROM products WHERE product_id=?').bind(productIdFor(planId)).first();
      if (product?.stripe_product_id) { try { await stripe.archiveProduct(product.stripe_product_id); } catch { /* best effort */ } }
    }
    await env.DB.prepare("UPDATE products SET state=CASE WHEN stripe_product_id IS NULL THEN 'deleted' ELSE 'archived' END WHERE product_id=?")
      .bind(productIdFor(planId)).run();
  }
  await env.DB.prepare('UPDATE subscription_plans SET state=?, version=version+1, updated_by=?, updated_at=? WHERE plan_id=?')
    .bind(body.state, principal.userUuid, epoch(), planId).run();
  const saved = await env.DB.prepare('SELECT * FROM subscription_plans WHERE plan_id=?').bind(planId).first();
  await audit(env, principal.userUuid, 'subscription_plan.' + body.state, planId, body.reason.trim(), saved);
  return json({ plan_id: planId, state: saved.state, version: saved.version });
}

export async function subscriptionAdmin(path, request, env, ingress) {
  const match = /^\/v1\/admin\/subscription-plans(?:\/([a-z0-9][a-z0-9_-]{2,63})\/(prices|state|sync))?$/.exec(path);
  if (!match && path !== '/v1/admin/subscriptions') return null;
  try {
    if (path === '/v1/admin/subscriptions') {
      if (request.method !== 'GET') return apiError('method_not_allowed', 405);
      const principal = await requireScope(request, env, ingress, 'operations:read');
      if (principal instanceof Response) return principal;
      const { results } = await env.DB.prepare(`SELECT stripe_subscription_id, user_uuid, app_id, plan_id, status, current_period_end,
        cancel_at_period_end, updated_at FROM subscriptions ORDER BY updated_at DESC LIMIT 200`).bind().all();
      return json({ items: results });
    }
    const writing = request.method !== 'GET';
    if (writing && request.method !== 'POST') return apiError('method_not_allowed', 405);
    if (!match[1] && !writing) {
      const principal = await requireScope(request, env, ingress, 'catalog:write');
      if (principal instanceof Response) return principal;
      return await listPlans(env, new URL(request.url).searchParams);
    }
    if (!writing) return apiError('method_not_allowed', 405);
    // Prices are commercial decisions (owner); plan text, state and sync need catalog:write.
    const principal = await requireScope(request, env, ingress, match[2] === 'prices' ? 'owner' : 'catalog:write');
    if (principal instanceof Response) return principal;
    if (match[2] === 'prices') { const stale = requireRecentLogin(principal); if (stale) return stale; }
    const body = await readJsonBody(request, 8192);
    if (!match[1]) return await savePlan(env, principal, body);
    if (match[2] === 'prices') return await savePrice(env, principal, match[1], body);
    if (match[2] === 'state') return await changeState(env, principal, match[1], body);
    if (!validReason(body?.reason)) return apiError('audit_reason_required', 400);
    const result = await syncPlan(env, match[1]);
    return result.error === 'plan_not_found' ? apiError('plan_not_found', 404) : json({ plan_id: match[1], ...result });
  } catch { return apiError('subscription_admin_unavailable', 503); }
}

// Cron: retry plans whose Stripe projection is pending.
export async function resumePlanSync(env, limit = 5) {
  if (!stripeClient(env)) return;
  const { results } = await env.DB.prepare(`SELECT plan_id FROM subscription_plans WHERE state='active' AND sync_state='pending' LIMIT ?`).bind(limit).all();
  for (const row of results) { try { await syncPlan(env, row.plan_id); } catch { /* next scan */ } }
}

// --- Settlement -----------------------------------------------------------------------------------

function periodEnd(subscription) {
  const value = subscription.current_period_end ?? subscription.items?.data?.[0]?.current_period_end;
  return Number.isSafeInteger(value) ? value : null;
}

function subscriptionPriceId(subscription) {
  const items = subscription.items?.data;
  if (!Array.isArray(items) || items.length !== 1) return null;
  return items[0].price?.id ?? null;
}

// Verifies the provider subscription belongs to one of our orders and mirrors it locally.
async function mirrorSubscription(env, subscription) {
  if (subscription?.object !== 'subscription' || !/^sub_[A-Za-z0-9_]{1,125}$/.test(subscription.id ?? '')
      || subscription.livemode !== (env.STRIPE_WEBHOOK_MODE === 'live') || subscription.metadata?.aryuki_service !== 'billing') {
    throw new Error('Unexpected subscription');
  }
  const orderId = subscription.metadata.aryuki_order_id;
  const order = await env.DB.prepare(`SELECT * FROM orders WHERE order_id=? AND stripe_account=? AND stripe_mode=? AND order_kind='subscription'`)
    .bind(orderId ?? '', env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE).first();
  const customer = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
  if (!order || customer !== order.stripe_customer_id || subscription.metadata.aryuki_plan_id !== order.plan_id) throw new Error('Subscription association mismatch');
  if (order.stripe_subscription_id && order.stripe_subscription_id !== subscription.id) throw new Error('Order already bound to another subscription');
  const priceId = subscriptionPriceId(subscription);
  // The order's plan, or (after a plan change) another plan of the same platform group.
  const known = priceId && await env.DB.prepare(`SELECT sp.plan_id FROM prices r JOIN subscription_plans sp ON sp.product_id=r.product_id JOIN subscription_plans op ON op.plan_id=?
    WHERE r.stripe_price_id=? AND (r.product_id=? OR (op.plan_group<>'app' AND sp.plan_group=op.plan_group))`).bind(order.plan_id, priceId, order.product_id).first();
  if (!known) throw new Error('Unknown subscription price');
  const now = epoch();
  const updatedAt = Number.isSafeInteger(subscription.created) ? Math.max(subscription.created, now) : now;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO subscriptions (stripe_account,stripe_mode,stripe_subscription_id,order_id,user_uuid,app_id,plan_id,
      stripe_customer_id,stripe_price_id,status,current_period_end,cancel_at_period_end,provider_updated_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(stripe_account,stripe_mode,stripe_subscription_id) DO UPDATE SET
      stripe_price_id=excluded.stripe_price_id, status=excluded.status, current_period_end=excluded.current_period_end,
      cancel_at_period_end=excluded.cancel_at_period_end, provider_updated_at=excluded.provider_updated_at, updated_at=excluded.updated_at`)
      .bind(env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, subscription.id, order.order_id, order.user_uuid, order.app_id, order.plan_id,
        customer, priceId, String(subscription.status).slice(0, 32), periodEnd(subscription), subscription.cancel_at_period_end ? 1 : 0, updatedAt, now),
    env.DB.prepare(`UPDATE orders SET stripe_subscription_id=?, updated_at=? WHERE order_id=? AND stripe_subscription_id IS NULL`)
      .bind(subscription.id, now, order.order_id),
  ]);
  // An ended subscription stops access at its end time, even if an earlier grant ran longer.
  if (subscription.status === 'canceled' && Number.isSafeInteger(subscription.ended_at)) {
    await env.DB.prepare(`UPDATE app_entitlements SET valid_until=MIN(valid_until, ?) WHERE source='stripe_subscription'
      AND entitlement_id IN (SELECT entitlement_id FROM subscription_invoice_grants WHERE stripe_subscription_id=?)`)
      .bind(subscription.ended_at, subscription.id).run();
    await env.DB.prepare(`UPDATE storage_capacity_grants SET expires_at=MIN(COALESCE(expires_at, ?), ?) WHERE grant_id=?`)
      .bind(subscription.ended_at, subscription.ended_at, 'subscription:' + subscription.id).run();
  }
  // Status, cancellation and period changes can change which allowance applies.
  await syncAiAllowance(env, order.user_uuid);
  return order;
}

function lineValues(line) {
  const price = line?.pricing?.price_details?.price ?? line?.price?.id ?? (typeof line?.price === 'string' ? line.price : null);
  const start = line?.period?.start;
  const end = line?.period?.end;
  if (!/^il_[A-Za-z0-9_]{1,125}$/.test(line?.id ?? '') || typeof price !== 'string' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start) return null;
  return { id: line.id, price, start, end };
}

// One entitlement per paid invoice line: valid until the line's period end plus the plan grace days.
async function grantInvoice(env, stripe, invoiceId) {
  const invoice = await stripe.getInvoice(invoiceId);
  if (invoice?.object !== 'invoice' || invoice.id !== invoiceId || invoice.livemode !== (env.STRIPE_WEBHOOK_MODE === 'live')) throw new Error('Unexpected invoice');
  const subscriptionId = invoiceSubscriptionId(invoice);
  if (!subscriptionId) return;
  const order = await mirrorSubscription(env, await stripe.getSubscription(subscriptionId));
  if (invoice.status !== 'paid') return;
  if (invoice.currency !== order.currency || !invoice.lines || invoice.lines.has_more || !Array.isArray(invoice.lines.data)) throw new Error('Unexpected invoice lines');
  const plan = await env.DB.prepare('SELECT grace_days FROM subscription_plans WHERE plan_id=?').bind(order.plan_id).first();
  const grace = (plan?.grace_days ?? 0) * 86400;
  const now = epoch();
  const paidPlans = [];
  for (const raw of invoice.lines.data) {
    const line = lineValues(raw);
    if (!line) continue;
    // Credit lines for unused time on the previous plan (negative proration) grant nothing.
    if (Number.isSafeInteger(raw.amount) && raw.amount < 0) continue;
    const known = await env.DB.prepare(`SELECT sp.plan_id FROM prices r JOIN subscription_plans sp ON sp.product_id=r.product_id JOIN subscription_plans op ON op.plan_id=?
    WHERE r.stripe_price_id=? AND (r.product_id=? OR (op.plan_group<>'app' AND sp.plan_group=op.plan_group))`).bind(order.plan_id, line.price, order.product_id).first();
    if (!known) continue;
    paidPlans.push({ plan_id: known.plan_id, end: line.end });
    const entitlementId = 'subline_' + line.id;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO subscription_invoice_grants (stripe_account,stripe_mode,invoice_line_id,stripe_invoice_id,stripe_subscription_id,
        entitlement_id,period_start,period_end,amount_paid,currency,granted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(stripe_account,stripe_mode,invoice_line_id) DO NOTHING`)
        .bind(env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, line.id, invoice.id, subscriptionId, entitlementId, line.start, line.end,
          Number.isSafeInteger(raw.amount) ? raw.amount : 0, invoice.currency, now),
      env.DB.prepare(`INSERT INTO app_entitlements (entitlement_id,user_uuid,app_id,source,source_event_id,permanent,valid_until)
        SELECT ?,?,?,'stripe_subscription',?,0,? WHERE EXISTS (SELECT 1 FROM registered_apps WHERE app_id=? AND status='active')
        ON CONFLICT(user_uuid,app_id,source,source_event_id) DO NOTHING`)
        .bind(entitlementId, order.user_uuid, order.app_id, line.id, line.end + grace, order.app_id),
    ]);
  }
  await env.DB.prepare(`UPDATE orders SET payment_status='paid', fulfillment_status=CASE WHEN EXISTS (
      SELECT 1 FROM subscription_invoice_grants g WHERE g.stripe_subscription_id=?) THEN 'fulfilled' ELSE 'manual_review' END, updated_at=?
    WHERE order_id=?`).bind(subscriptionId, now, order.order_id).run();
  // The plan paid for the latest period is the subscription's plan from now on (upgrades, and downgrades at renewal).
  const latest = paidPlans.sort((a, b) => b.end - a.end)[0];
  if (latest) {
    await env.DB.prepare(`UPDATE subscriptions SET plan_id=?, pending_plan_id=CASE WHEN pending_plan_id=? THEN NULL ELSE pending_plan_id END,
      pending_price_id=CASE WHEN pending_plan_id=? THEN NULL ELSE pending_price_id END WHERE stripe_account=? AND stripe_mode=? AND stripe_subscription_id=?`)
      .bind(latest.plan_id, latest.plan_id, latest.plan_id, env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, subscriptionId).run();
    await env.DB.prepare(`UPDATE subscription_plan_changes SET state='applied', applied_at=? WHERE stripe_subscription_id=? AND to_plan_id=? AND state='scheduled'`)
      .bind(now, subscriptionId, latest.plan_id).run();
  }
  await recordInvoiceReceipt(env, invoice, order);
  await extendStorageGrant(env, subscriptionId, order);
  // Automatic gifts for subscriptions: every paid period, flagged when it is the first payment.
  await triggerEventStatement(env.DB, { key: 'invoice:' + invoice.id, kind: 'subscription', target: order.plan_id, userUuid: order.user_uuid,
    firstPayment: invoice.billing_reason === 'subscription_create' }).run();
  // A paid period (first payment or renewal) extends or starts the allowance; duplicate events change nothing.
  await syncAiAllowance(env, order.user_uuid);
}

/** A storage subscription's capacity: one grant per subscription, valid to the latest paid period end plus grace. */
async function extendStorageGrant(env, subscriptionId, order) {
  const current = await env.DB.prepare('SELECT plan_id FROM subscriptions WHERE stripe_subscription_id=?').bind(subscriptionId).first();
  const plan = await env.DB.prepare('SELECT plan_group, entitlement_json, grace_days FROM subscription_plans WHERE plan_id=?').bind(current?.plan_id ?? order.plan_id).first();
  if (plan?.plan_group !== 'storage') return;
  const bytes = JSON.parse(plan.entitlement_json || '{}').storage_bytes;
  const paid = await env.DB.prepare('SELECT MAX(period_end) AS until FROM subscription_invoice_grants WHERE stripe_subscription_id=?').bind(subscriptionId).first();
  if (!bytes || !paid?.until) return;
  const until = paid.until + (plan.grace_days ?? 0) * 86400;
  await env.DB.prepare(`INSERT INTO storage_capacity_grants (grant_id,user_uuid,bytes,expires_at) VALUES (?,?,?,?)
    ON CONFLICT(grant_id) DO UPDATE SET bytes=excluded.bytes, expires_at=MAX(COALESCE(storage_capacity_grants.expires_at,0), excluded.expires_at)`)
    .bind('subscription:' + subscriptionId, order.user_uuid, bytes, until).run();
}

/** After a plan change: the storage grant follows the subscription's current plan. */
export async function refreshStorageGrant(env, subscriptionId) {
  const sub = await env.DB.prepare('SELECT order_id FROM subscriptions WHERE stripe_subscription_id=?').bind(subscriptionId).first();
  const order = sub && await env.DB.prepare('SELECT * FROM orders WHERE order_id=?').bind(sub.order_id).first();
  if (order) await extendStorageGrant(env, subscriptionId, order);
}

export async function settleSubscriptionCheckout(env, stripe, session, order) {
  const subscriptionId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
  if (!/^sub_[A-Za-z0-9_]{1,125}$/.test(subscriptionId ?? '')) throw new Error('Subscription missing from Checkout');
  await env.DB.prepare(`UPDATE orders SET stripe_session_id=?, checkout_state='complete', checkout_url=NULL, updated_at=?
    WHERE order_id=? AND (stripe_session_id IS NULL OR stripe_session_id=?)`).bind(session.id, epoch(), order.order_id, session.id).run();
  const subscription = await stripe.getSubscription(subscriptionId);
  await mirrorSubscription(env, subscription);
  const invoice = typeof subscription.latest_invoice === 'string' ? subscription.latest_invoice : subscription.latest_invoice?.id;
  if (session.payment_status === 'paid' && /^in_/.test(invoice ?? '')) await grantInvoice(env, stripe, invoice);
}

export async function settleSubscriptionEvent(env, stripe, event) {
  if (event.event_type.startsWith('invoice.')) {
    if (!/^in_/.test(event.stripe_object_id ?? '')) return;
    if (event.event_type === 'invoice.paid') return grantInvoice(env, stripe, event.stripe_object_id);
    const invoice = await stripe.getInvoice(event.stripe_object_id);
    const subscriptionId = invoiceSubscriptionId(invoice);
    if (subscriptionId) await mirrorSubscription(env, await stripe.getSubscription(subscriptionId));
    return;
  }
  if (!/^sub_/.test(event.stripe_object_id ?? '')) return;
  await mirrorSubscription(env, await stripe.getSubscription(event.stripe_object_id));
}

// --- User -----------------------------------------------------------------------------------------

export async function userSubscriptionsRoute(request, env, ingress) {
  if (request.method !== 'GET') return apiError('method_not_allowed', 405);
  const principal = await accountPrincipal(request, env, ingress, { allowBearer: true });
  if (principal instanceof Response) return principal;
  try {
    const { results } = await env.DB.prepare(`SELECT s.stripe_subscription_id AS id, s.app_id, s.plan_id, p.name AS plan_name, p.plan_group, s.status,
        s.pending_plan_id, (SELECT name FROM subscription_plans x WHERE x.plan_id = s.pending_plan_id) AS pending_plan_name,
        s.current_period_end, s.cancel_at_period_end, r.billing_interval AS interval, r.unit_amount, r.currency,
        (SELECT MAX(e.valid_until) FROM app_entitlements e JOIN subscription_invoice_grants g ON g.entitlement_id=e.entitlement_id
          WHERE g.stripe_subscription_id=s.stripe_subscription_id AND e.revoked_at IS NULL) AS access_until
      FROM subscriptions s JOIN subscription_plans p ON p.plan_id=s.plan_id
      LEFT JOIN prices r ON r.stripe_price_id=s.stripe_price_id AND r.stripe_account=s.stripe_account AND r.stripe_mode=s.stripe_mode
      WHERE s.user_uuid=? AND s.stripe_account=? AND s.stripe_mode=? ORDER BY s.updated_at DESC LIMIT 50`)
      .bind(principal.userUuid, env.STRIPE_ACCOUNT_ID ?? '', env.STRIPE_WEBHOOK_MODE ?? '').all();
    const items = [];
    for (const row of results) {
      const active = liveStatuses.has(row.status);
      // Platform plans list the other plans of their group the person can change to (upgrade now, downgrade at renewal).
      const options = active && row.plan_group && row.plan_group !== 'app' && row.cancel_at_period_end !== 1
        ? (await changeOptions(env, row)).map(({ price_id: _, ...option }) => option) : [];
      items.push({ ...row, active, cancel_at_period_end: row.cancel_at_period_end === 1, change_options: options });
    }
    return json({ items });
  } catch { return apiError('subscriptions_unavailable', 503); }
}
