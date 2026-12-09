import { apiError,noStore } from '../account-session.mjs';
import { requireBillingAdmin } from '../admin.mjs';
import { readJsonBody } from '../json-body.mjs';
import { stripeClient } from './adapter.mjs';
import { settleRefundEvent } from './refunds.mjs';

const operationId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const now=()=>Math.floor(Date.now()/1000);
const read=(db,operation)=>db.prepare(`SELECT r.*,o.stripe_payment_intent_id AS intent,o.currency FROM admin_refund_requests r
  JOIN orders o ON o.order_id=r.order_id WHERE r.operation_id=?`).bind(operation).first();

function receipt(row) {
  return Response.json({operation_id:row.operation_id,status:row.status,refund_id:row.stripe_refund_id},
    {status:row.status==='confirmed'?200:202,headers:noStore});
}

async function adopt(env,stripe,row,refund) {
  if (refund?.object!=='refund' || !/^re_[A-Za-z0-9_]{1,125}$/.test(refund.id ?? '')
      || refund.metadata?.aryuki_refund_operation!==row.operation_id || refund.amount!==row.amount
      || refund.currency!==row.currency || refund.payment_intent!==row.intent) throw new Error('Refund receipt mismatch');
  if (!Number.isSafeInteger(refund.created) || refund.created<1) throw new Error('Invalid Stripe receipt timestamp');
  await settleRefundEvent(env,stripe,{stripe_object_id:refund.id,provider_created_at:refund.created});
  const result=await env.DB.prepare(`UPDATE admin_refund_requests SET status='confirmed',stripe_refund_id=? WHERE operation_id=?
    AND EXISTS(SELECT 1 FROM stripe_refunds WHERE refund_id=? AND order_id=admin_refund_requests.order_id AND amount=admin_refund_requests.amount)`)
    .bind(refund.id,row.operation_id,refund.id).run();
  if (!result.meta.changes) throw new Error('Refund ledger receipt was not durable');
}

export async function requestRefund(env,stripe,actor,body) {
  const order=body?.order_id;
  const operation=body?.operation_id;
  const reason=typeof body?.reason==='string' ? body.reason.trim() : '';
  const amount=body?.amount;
  if (!operationId.test(operation ?? '') || !/^[A-Za-z0-9_-]{12,128}$/.test(order ?? '')
      || !Number.isSafeInteger(amount) || amount<1 || reason.length<4 || reason.length>300 || body.confirm!==true) {
    return apiError('invalid_refund_request',400);
  }
  const existing=row=>row.order_id===order && row.amount===amount && row.reason===reason && row.actor===actor
    ? receipt(row) : apiError('refund_operation_conflict',409);
  const db=env.DB;
  const saved=await read(db,operation);
  if (saved) return existing(saved);
  // AI credit top-ups are not refundable; an administrator may override that on purpose (recorded with the reason).
  const topup=await db.prepare('SELECT topup_credits FROM orders WHERE order_id=?').bind(order).first();
  if (topup?.topup_credits && body.override_non_refundable!==true) return apiError('topup_not_refundable',409);
  const entered=await db.prepare(`INSERT INTO admin_refund_requests(operation_id,order_id,actor,reason,amount,status,retry_at)
    SELECT ?,o.order_id,?,?,?,'dispatching',unixepoch()+60 FROM orders o
    WHERE o.order_id=? AND o.stripe_account=? AND o.stripe_mode=? AND o.payment_status='paid'
    AND o.stripe_payment_intent_id IS NOT NULL AND o.currency='hkd'
    AND ?<=o.unit_amount*o.quantity-(SELECT COALESCE(SUM(r.amount),0) FROM stripe_refunds r
      WHERE r.order_id=o.order_id AND r.status IN ('succeeded','pending','requires_action'))
    AND NOT EXISTS (SELECT 1 FROM stripe_disputes d WHERE d.order_id=o.order_id AND d.status NOT IN ('won','warning_closed','prevented'))
    ON CONFLICT DO NOTHING`).bind(operation,actor,reason,amount,order,env.STRIPE_ACCOUNT_ID,env.STRIPE_WEBHOOK_MODE,amount).run();
  const row=await read(db,operation);
  if (!entered.meta.changes) return row ? existing(row) : apiError('order_not_refundable',409);
  try {
    const refund=await stripe.createRefund(row.intent,amount,operation);
    await adopt(env,stripe,row,refund);
  } catch {
    await db.prepare("UPDATE admin_refund_requests SET status='checking' WHERE operation_id=? AND status='dispatching'").bind(operation).run();
  }
  return receipt(await read(db,operation));
}

export async function drainRefundCommands(env,stripe) {
  if (!stripe) return;
  const db=env.DB;
  const {results}=await db.prepare(`SELECT r.operation_id FROM admin_refund_requests r JOIN orders o USING(order_id)
    WHERE r.status IN ('dispatching','checking') AND r.retry_at<=unixepoch() AND o.stripe_account=? AND o.stripe_mode=?
    ORDER BY r.retry_at LIMIT 5`).bind(env.STRIPE_ACCOUNT_ID,env.STRIPE_WEBHOOK_MODE).all();
  for (const item of results) {
    const operation=item.operation_id;
    const claimed=await db.prepare(`UPDATE admin_refund_requests SET retry_at=unixepoch()+360,attempts=attempts+1,status='checking'
      WHERE operation_id=? AND status IN ('dispatching','checking') AND retry_at<=unixepoch() RETURNING attempts`).bind(operation).first();
    if (!claimed) continue;
    const row=await read(db,operation);
    try {
      const found=await stripe.findRefund(row.intent,operation);
      if (found) await adopt(env,stripe,row,found);
    } catch {
      // A failed lookup cannot justify another refund creation.
    }
    if (claimed.attempts>=12) {
      await db.prepare("UPDATE admin_refund_requests SET status='review' WHERE operation_id=? AND status='checking'").bind(operation).run();
    }
  }
}

export async function adminRefundCommand(request,env,ingress) {
  if (!['GET','POST'].includes(request.method)) return apiError('method_not_allowed',405);
  try {
    const operator=await requireBillingAdmin(request,env,ingress,request.method==='POST'?'owner':'payments:refund');
    if (operator instanceof Response) return operator;
    if (request.method==='GET') {
      const {results}=await env.DB.prepare(`SELECT r.operation_id,r.order_id,r.status,r.amount,r.created_at,r.stripe_refund_id
        FROM admin_refund_requests r JOIN orders o USING(order_id) WHERE o.stripe_account=? AND o.stripe_mode=?
        ORDER BY r.created_at DESC LIMIT 50`).bind(env.STRIPE_ACCOUNT_ID??'',env.STRIPE_WEBHOOK_MODE??'').all();
      return Response.json({items:results,can_request:operator.userUuid==='admin' && env.STRIPE_ADMIN_REFUNDS_ENABLED==='true'}, {headers:noStore});
    }
    const age=now()-operator.authenticatedAt;
    if (!Number.isSafeInteger(operator.authenticatedAt) || age<0 || age>300) return apiError('recent_login_required',403);
    const stripe=stripeClient(env);
    if (!stripe || env.STRIPE_ADMIN_REFUNDS_ENABLED!=='true') return apiError('refund_commands_unavailable',503);
    const body=await readJsonBody(request,4096);
    if (!body || body.operation_id!==request.headers.get('idempotency-key')) return apiError('invalid_refund_request',400);
    return await requestRefund(env,stripe,operator.userUuid,body);
  } catch { return apiError('refund_commands_unavailable',503); }
}
