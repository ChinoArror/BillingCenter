// Changing between platform plans of the same group (Pro <-> Max, or storage sizes), modelled on Claude's subscription
// billing:
//   upgrade    (the other plan costs more for the same billing period) applies now: Stripe invoices the pro-rated
//              difference for the rest of the period and the change takes effect only once that invoice is paid
//   downgrade  (it costs less) is scheduled for the end of the paid period: no refund, no charge; the person keeps the
//              current plan until then. Shortly before the period ends Billing moves the Stripe subscription to the new
//              price without proration, so the renewal invoice charges it and switches the plan.
// The 5-hour and weekly windows keep running; only their limits change (remaining = new limit - used).
//   GET  /v1/me/subscriptions                    lists change options and any scheduled change (subscriptions.mjs)
//   POST /v1/me/subscriptions/<sub>/change       {plan_id, confirm: true}; choosing the current plan cancels a scheduled downgrade
import { accountPrincipal, apiError, noStore, validWriteOrigin } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { stripeClient } from './stripe/adapter.mjs';
import { syncAiAllowance } from './ai-allowance.mjs';

const json = (value, status = 200) => Response.json(value, { status, headers: noStore });
const epoch = () => Math.floor(Date.now() / 1000);
const live = "('active','trialing','past_due')";

/** The subscription with its current plan and price (interval, amount), or null. */
async function subscriptionView(env, userUuid, subscriptionId) {
  return env.DB.prepare(`SELECT s.*, p.plan_group, p.name AS plan_name, r.billing_interval AS interval, r.unit_amount, r.currency
    FROM subscriptions s JOIN subscription_plans p ON p.plan_id = s.plan_id
    LEFT JOIN prices r ON r.stripe_price_id = s.stripe_price_id AND r.stripe_account = s.stripe_account AND r.stripe_mode = s.stripe_mode
    WHERE s.stripe_account = ? AND s.stripe_mode = ? AND s.user_uuid = ? AND s.stripe_subscription_id = ?`)
    .bind(env.STRIPE_ACCOUNT_ID ?? '', env.STRIPE_WEBHOOK_MODE ?? '', userUuid, subscriptionId).first();
}

/** Other plans of the same platform group with an active price for the same billing period. */
export async function changeOptions(env, sub) {
  if (!sub || sub.plan_group === 'app' || !sub.interval || sub.unit_amount == null) return [];
  const { results } = await env.DB.prepare(`SELECT p.plan_id, p.name, p.entitlement_json, r.unit_amount, r.currency, r.stripe_price_id
    FROM subscription_plans p JOIN prices r ON r.product_id = p.product_id AND r.active = 1 AND r.billing_interval = ?
      AND r.stripe_account = ? AND r.stripe_mode = ? AND r.stripe_price_id IS NOT NULL
    WHERE p.plan_group = ? AND p.state = 'active' AND p.plan_id <> ? ORDER BY r.unit_amount, p.position`)
    .bind(sub.interval, env.STRIPE_ACCOUNT_ID ?? '', env.STRIPE_WEBHOOK_MODE ?? '', sub.plan_group, sub.plan_id).all();
  return results.map(row => ({ plan_id: row.plan_id, name: row.name, unit_amount: row.unit_amount, currency: row.currency, interval: sub.interval,
    entitlement: JSON.parse(row.entitlement_json || '{}'), direction: row.unit_amount >= sub.unit_amount ? 'upgrade' : 'downgrade', price_id: row.stripe_price_id }));
}

async function record(env, sub, toPlan, direction, state) {
  await env.DB.prepare(`INSERT INTO subscription_plan_changes (change_id,stripe_subscription_id,user_uuid,from_plan_id,to_plan_id,direction,state,applied_at)
    VALUES (?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(), sub.stripe_subscription_id, sub.user_uuid, sub.plan_id, toPlan, direction, state,
    state === 'applied' ? epoch() : null).run();
}

async function requestChange(env, stripe, userUuid, subscriptionId, body) {
  if (typeof body?.plan_id !== 'string' || body.confirm !== true) return apiError('invalid_plan_change', 400);
  const sub = await subscriptionView(env, userUuid, subscriptionId);
  if (!sub) return apiError('subscription_not_found', 404);
  if (!['active', 'trialing'].includes(sub.status) || sub.cancel_at_period_end) return apiError('subscription_not_changeable', 409);
  // Choosing the current plan cancels a scheduled downgrade.
  if (body.plan_id === sub.plan_id) {
    if (!sub.pending_plan_id) return json({ state: 'unchanged' });
    await env.DB.prepare(`UPDATE subscriptions SET pending_plan_id=NULL, pending_price_id=NULL, pending_requested_at=NULL WHERE stripe_subscription_id=?`).bind(subscriptionId).run();
    await env.DB.prepare(`UPDATE subscription_plan_changes SET state='cancelled' WHERE stripe_subscription_id=? AND state='scheduled'`).bind(subscriptionId).run();
    await record(env, sub, sub.plan_id, 'cancel_downgrade', 'applied');
    return json({ state: 'cancelled' });
  }
  const option = (await changeOptions(env, sub)).find(item => item.plan_id === body.plan_id);
  if (!option) return apiError('plan_change_unavailable', 409);
  if (option.direction === 'downgrade') {
    await env.DB.prepare(`UPDATE subscriptions SET pending_plan_id=?, pending_price_id=?, pending_requested_at=? WHERE stripe_subscription_id=?`)
      .bind(option.plan_id, option.price_id, epoch(), subscriptionId).run();
    await env.DB.prepare(`UPDATE subscription_plan_changes SET state='cancelled' WHERE stripe_subscription_id=? AND state='scheduled'`).bind(subscriptionId).run();
    await record(env, sub, option.plan_id, 'downgrade', 'scheduled');
    return json({ state: 'scheduled', plan_id: option.plan_id, effective_at: sub.current_period_end });
  }
  // Upgrade: Stripe invoices the pro-rated difference now; the new plan applies once it is paid.
  if (!stripe) return apiError('checkout_unavailable', 503);
  let updated;
  try {
    const current = await stripe.getSubscription(subscriptionId);
    const item = current?.items?.data?.[0];
    if (!item?.id || current.items.data.length !== 1) throw new Error('Unexpected subscription items');
    updated = await stripe.changeSubscriptionPrice(subscriptionId, item.id, option.price_id, true, `${subscriptionId}-${option.plan_id}-${sub.stripe_price_id}`);
  } catch {
    await record(env, sub, option.plan_id, 'upgrade', 'failed');
    return apiError('plan_change_failed', 502);
  }
  if (updated?.pending_update || updated?.items?.data?.[0]?.price?.id !== option.price_id) {
    await record(env, sub, option.plan_id, 'upgrade', 'payment_required');
    return json({ state: 'payment_required' }, 402);
  }
  await env.DB.prepare(`UPDATE subscriptions SET plan_id=?, stripe_price_id=?, pending_plan_id=NULL, pending_price_id=NULL, pending_requested_at=NULL, updated_at=?
    WHERE stripe_subscription_id=?`).bind(option.plan_id, option.price_id, epoch(), subscriptionId).run();
  await env.DB.prepare(`UPDATE subscription_plan_changes SET state='cancelled' WHERE stripe_subscription_id=? AND state='scheduled'`).bind(subscriptionId).run();
  await record(env, sub, option.plan_id, 'upgrade', 'applied');
  await syncAiAllowance(env, userUuid);
  const { refreshStorageGrant } = await import('./subscriptions.mjs');
  await refreshStorageGrant(env, subscriptionId);
  return json({ state: 'applied', plan_id: option.plan_id });
}

/** Scheduled downgrades: within the last hour of the paid period, move the Stripe price (no proration) for renewal. */
export async function applyScheduledPlanChanges(env, limit = 10) {
  const stripe = stripeClient(env);
  if (!stripe) return;
  const { results } = await env.DB.prepare(`SELECT stripe_subscription_id, pending_price_id, current_period_end FROM subscriptions
    WHERE pending_plan_id IS NOT NULL AND pending_price_id IS NOT NULL AND stripe_price_id <> pending_price_id AND status IN ${live}
      AND cancel_at_period_end = 0 AND current_period_end IS NOT NULL AND current_period_end <= ? LIMIT ?`).bind(epoch() + 3600, limit).all().catch(() => ({ results: [] }));
  for (const row of results) {
    try {
      const current = await stripe.getSubscription(row.stripe_subscription_id);
      const item = current?.items?.data?.[0];
      if (!item?.id) continue;
      await stripe.changeSubscriptionPrice(row.stripe_subscription_id, item.id, row.pending_price_id, false, `${row.stripe_subscription_id}-renewal-${row.current_period_end}`);
    } catch { /* Next run. */ }
  }
}

export async function planChangeRoute(path, request, env, ingress) {
  const match = /^\/v1\/me\/subscriptions\/(sub_[A-Za-z0-9_]{1,125})\/change$/.exec(path);
  if (!match) return null;
  if (request.method !== 'POST') return apiError('method_not_allowed', 405);
  if (!validWriteOrigin(request, ingress)) return apiError('invalid_origin', 403);
  const principal = await accountPrincipal(request, env, ingress);
  if (principal instanceof Response) return principal;
  if (principal.userUuid === 'admin') return apiError('personal_account_required', 403);
  try { return await requestChange(env, stripeClient(env), principal.userUuid, match[1], await readJsonBody(request, 1024)); }
  catch { return apiError('subscriptions_unavailable', 503); }
}

export { subscriptionView };
