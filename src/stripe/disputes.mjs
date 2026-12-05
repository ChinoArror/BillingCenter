import { apiError, noStore } from '../account-session.mjs';
import { requireBillingAdmin } from '../admin.mjs';

const disputeId = /^du_[A-Za-z0-9_]{1,125}$/;
const chargeId = /^ch_[A-Za-z0-9_]{1,125}$/;
const intentId = /^pi_[A-Za-z0-9_]{1,125}$/;
const orderId = /^[A-Za-z0-9_-]{12,128}$/;
const terminal = ['won','lost','warning_closed','prevented'];
const statuses = [...terminal,'warning_needs_response','warning_under_review','needs_response','under_review'];

export const disputeEvents = new Set(['charge.dispute.created','charge.dispute.updated','charge.dispute.closed',
  'charge.dispute.funds_withdrawn','charge.dispute.funds_reinstated']);

export function disputeEventObject(event) {
  return disputeEvents.has(event.type) && event.data?.object?.object==='dispute' && disputeId.test(event.data.object.id ?? '');
}

export async function settleDisputeEvent(env,stripe,event) {
  const { DB:db,STRIPE_ACCOUNT_ID:account,STRIPE_WEBHOOK_MODE:mode } = env;
  if (!disputeId.test(event.stripe_object_id ?? '')) throw new Error('Invalid dispute reference');
  const dispute=await stripe.getDispute(event.stripe_object_id);
  if (dispute?.object!=='dispute' || dispute.id!==event.stripe_object_id || dispute.livemode!==(mode==='live')
      || !chargeId.test(dispute.charge ?? '') || !statuses.includes(dispute.status)
      || !Number.isSafeInteger(dispute.amount) || dispute.amount<1 || !/^[a-z]{3}$/.test(dispute.currency ?? '')) {
    throw new Error('Invalid Stripe dispute');
  }
  const charge=await stripe.getCharge(dispute.charge);
  if (charge?.id!==dispute.charge || charge.object!=='charge' || charge.livemode!==(mode==='live')) throw new Error('Invalid disputed charge');
  if (charge.metadata?.aryuki_service!=='billing') return;
  const order=charge.metadata.aryuki_order_id;
  if (!orderId.test(order ?? '') || !intentId.test(charge.payment_intent ?? '')
      || dispute.payment_intent && dispute.payment_intent!==charge.payment_intent) throw new Error('Invalid dispute association');
  const row=await db.prepare('SELECT * FROM orders WHERE order_id=? AND stripe_account=? AND stripe_mode=?').bind(order,account,mode).first();
  if (!row) return;
  if (row.payment_status!=='paid' || !row.stripe_payment_intent_id) throw new Error('Waiting for payment verification');
  if (row.stripe_payment_intent_id!==charge.payment_intent || charge.customer!==row.stripe_customer_id
      || charge.paid!==true || charge.currency!==row.currency || charge.amount_captured!==row.unit_amount*row.quantity) {
    throw new Error('Disputed charge does not match the paid order');
  }
  const due=dispute.evidence_details?.due_by;
  await db.prepare(`INSERT INTO stripe_disputes(stripe_account,stripe_mode,dispute_id,order_id,stripe_charge_id,stripe_payment_intent_id,
    amount,currency,status,reason,evidence_due_at,observed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(stripe_account,stripe_mode,dispute_id) DO UPDATE SET amount=excluded.amount,currency=excluded.currency,
      status=excluded.status,reason=excluded.reason,evidence_due_at=excluded.evidence_due_at,observed_at=excluded.observed_at
    WHERE excluded.observed_at>=stripe_disputes.observed_at AND stripe_disputes.order_id=excluded.order_id
      AND stripe_disputes.stripe_charge_id=excluded.stripe_charge_id
      AND (stripe_disputes.status NOT IN ('won','lost','warning_closed','prevented') OR excluded.status=stripe_disputes.status)`)
    .bind(account,mode,dispute.id,order,charge.id,charge.payment_intent,dispute.amount,dispute.currency,dispute.status,
      /^[a-z_]{1,64}$/.test(dispute.reason ?? '')?dispute.reason:null,Number.isSafeInteger(due)&&due>0?due:null,event.provider_created_at).run();
}

export async function listDisputes(request,env,ingress) {
  if (request.method!=='GET') return apiError('method_not_allowed',405);
  try {
    const operator=await requireBillingAdmin(request,env,ingress,'payments:refund');
    if (operator instanceof Response) return operator;
    const {results}=await env.DB.prepare(`SELECT dispute_id,order_id,amount,currency,status,reason,evidence_due_at,observed_at
      FROM stripe_disputes WHERE stripe_account=? AND stripe_mode=? ORDER BY observed_at DESC,dispute_id LIMIT 100`)
      .bind(env.STRIPE_ACCOUNT_ID??'',env.STRIPE_WEBHOOK_MODE??'').all();
    return Response.json({items:results},{headers:noStore});
  } catch { return apiError('dispute_history_unavailable',503); }
}
