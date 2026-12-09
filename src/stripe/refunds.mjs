import { apiError, noStore } from '../account-session.mjs';
import { requireBillingAdmin } from '../admin.mjs';
import { revokeOrderGifts } from '../gift-rules.mjs';
import { revokeTopupCredits } from '../credit-topup.mjs';

const refundId = /^re_[A-Za-z0-9_]{1,125}$/;
const chargeId = /^ch_[A-Za-z0-9_]{1,125}$/;
const intentId = /^pi_[A-Za-z0-9_]{1,125}$/;
const orderId = /^[A-Za-z0-9_-]{12,128}$/;
const statuses = ['pending','requires_action','succeeded','failed','canceled'];
const reasons = ['duplicate','fraudulent','requested_by_customer','expired_uncaptured_charge'];

export const refundEvents = new Set(['refund.created', 'refund.updated', 'refund.failed']);

export function refundEventObject(event) {
  return refundEvents.has(event.type) && event.data?.object?.object === 'refund'
    && refundId.test(event.data.object.id ?? '');
}

export async function settleRefundEvent(env, stripe, event) {
  const db = env.DB;
  const account = env.STRIPE_ACCOUNT_ID;
  const mode = env.STRIPE_WEBHOOK_MODE;
  const live = mode === 'live';
  const refund = await stripe.getRefund(event.stripe_object_id);
  if (refund?.object !== 'refund' || refund.id !== event.stripe_object_id
      || !chargeId.test(refund.charge ?? '') || !statuses.includes(refund.status)) throw new Error('Invalid Stripe refund');

  const charge = await stripe.getCharge(refund.charge);
  if (charge?.object !== 'charge' || charge.id !== refund.charge || charge.livemode !== live) {
    throw new Error('Invalid Stripe charge');
  }
  // The merchant may have payments from other integrations in the same Stripe account.
  if (charge.metadata?.aryuki_service !== 'billing') return;
  const id = charge.metadata.aryuki_order_id;
  if (!orderId.test(id ?? '') || !intentId.test(charge.payment_intent ?? '')
      || refund.payment_intent !== charge.payment_intent) throw new Error('Invalid Stripe refund association');
  const order = await db.prepare('SELECT * FROM orders WHERE order_id=? AND stripe_account=? AND stripe_mode=?')
    .bind(id,account,mode).first();
  if (!order) return;
  if (order.payment_status !== 'paid') throw new Error('Waiting for Checkout settlement');
  const total = order.unit_amount * order.quantity;
  if (charge.paid !== true || charge.amount_captured !== total || charge.customer !== order.stripe_customer_id
      || charge.currency !== order.currency || refund.currency !== order.currency
      || !Number.isSafeInteger(refund.amount) || refund.amount < 1 || refund.amount > total
      || order.stripe_payment_intent_id && order.stripe_payment_intent_id !== charge.payment_intent) {
    throw new Error('Stripe refund does not match the original payment');
  }
  if (!order.stripe_payment_intent_id) {
    const session = await stripe.getSession(order.stripe_session_id);
    if (session?.id !== order.stripe_session_id || session.payment_status !== 'paid' || session.livemode !== live
        || session.payment_intent !== charge.payment_intent || session.amount_total !== total || session.currency !== order.currency
        || session.metadata?.aryuki_service !== 'billing' || session.metadata.aryuki_order_id !== id) {
      throw new Error('Unable to verify historical payment association');
    }
  }
  const existing = await db.prepare('SELECT * FROM stripe_refunds WHERE stripe_account=? AND stripe_mode=? AND refund_id=?')
    .bind(account,mode,refund.id).first();
  if (existing && (existing.order_id !== id || existing.amount !== refund.amount || existing.currency !== refund.currency
      || existing.stripe_charge_id !== charge.id || existing.stripe_payment_intent_id !== charge.payment_intent)) {
    throw new Error('Stripe refund identity changed');
  }
  const observed = event.provider_created_at;
  const reason = reasons.includes(refund.reason) ? refund.reason : null;
  await db.batch([
    db.prepare(`UPDATE orders SET stripe_payment_intent_id=? WHERE order_id=? AND stripe_payment_intent_id IS NULL`)
      .bind(charge.payment_intent,id),
    db.prepare(`INSERT INTO stripe_refunds(stripe_account,stripe_mode,refund_id,order_id,stripe_charge_id,stripe_payment_intent_id,
      amount,currency,status,reason,observed_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,? FROM orders WHERE order_id=? AND stripe_payment_intent_id=?
      ON CONFLICT(stripe_account,stripe_mode,refund_id) DO UPDATE SET status=excluded.status,reason=excluded.reason,observed_at=excluded.observed_at
      WHERE excluded.observed_at>=stripe_refunds.observed_at AND stripe_refunds.order_id=excluded.order_id
        AND stripe_refunds.amount=excluded.amount AND stripe_refunds.currency=excluded.currency
        AND (stripe_refunds.status IN ('pending','requires_action') OR excluded.status=stripe_refunds.status
          OR (stripe_refunds.status='succeeded' AND excluded.status='failed'))`)
      .bind(account,mode,refund.id,id,charge.id,charge.payment_intent,refund.amount,refund.currency,refund.status,reason,observed,
        id,charge.payment_intent),
    db.prepare(`UPDATE app_entitlements SET revoked_at=unixepoch()
      WHERE source='stripe_lifetime' AND source_event_id=? AND revoked_at IS NULL
      AND (SELECT COALESCE(SUM(amount),0) FROM stripe_refunds WHERE order_id=? AND status='succeeded')=?`).bind(id,id,total),
  ]);
  // A full refund also withdraws the gifts this order triggered (unused amounts reclaimed; what was used stays used).
  const refunded = await db.prepare(`SELECT COALESCE(SUM(amount),0) AS total FROM stripe_refunds WHERE order_id=? AND status='succeeded'`).bind(id).first();
  if (refunded?.total === total) {
    await revokeOrderGifts(env, id);
    // A credit top-up (refunded only by an administrator's override): what is left of its credits is withdrawn.
    await revokeTopupCredits(env, id);
  }
}

export async function listRefunds(request, env, ingress) {
  if (request.method !== 'GET') return apiError('method_not_allowed', 405);
  try {
    const admin = await requireBillingAdmin(request,env,ingress,'payments:refund');
    if (admin instanceof Response) return admin;
    const { results } = await env.DB.prepare(`SELECT refund_id, order_id, amount, currency, status, reason, observed_at
      FROM stripe_refunds WHERE stripe_account=? AND stripe_mode=? ORDER BY observed_at DESC,refund_id LIMIT 100`)
      .bind(env.STRIPE_ACCOUNT_ID ?? '',env.STRIPE_WEBHOOK_MODE ?? '').all();
    return Response.json({items:results},{headers:noStore});
  } catch {
    return apiError('refund_history_unavailable', 503);
  }
}
