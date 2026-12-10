import { apiError, billingAdminScopes, noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';

const json=value=>Response.json(value,{headers:noStore});

async function operatorFeed(env, uuid) {
  const scopes=await billingAdminScopes(env,uuid);
  if (!scopes.length) return null;
  const {results}=await env.DB.prepare(`WITH operations AS (
    SELECT 'refund:'||r.refund_id AS id,'billing' AS category,'Refund needs review' AS title,
      'A refund is pending or failed. Open Refunds to review its status.' AS body,1 AS important,r.observed_at AS created_at
      FROM stripe_refunds r WHERE ?=1 AND r.status IN ('pending','requires_action','failed')
    UNION ALL
    SELECT 'refund-operation:'||operation_id,'billing','Refund request needs reconciliation',
      'Review the request and verify its outcome before retrying a refund.',1,created_at FROM admin_refund_requests
      WHERE ?=1 AND status IN ('checking','review')
    UNION ALL
    SELECT 'dispute:'||dispute_id,'billing','Dispute needs review',
      'Open Disputes to review the linked order and evidence deadline.',1,observed_at FROM stripe_disputes
      WHERE ?=1 AND status IN ('needs_response','warning_needs_response')
    UNION ALL
    SELECT 'inbox:'||event_id,'system','Stripe event failed','Review the payment inbox before replaying this event.',1,received_at
      FROM stripe_events WHERE ?=1 AND status='failed'
    UNION ALL
    SELECT 'catalog:'||app_id||':'||task_type||':'||revision,'app_updates','Product configuration required',
      'An App needs its lifetime product put on sale.',0,updated_at FROM app_catalog_configuration_tasks t
      WHERE ?=1 AND t.state='configuration_required' AND t.task_type='lifetime' AND NOT EXISTS (SELECT 1 FROM products lp WHERE lp.app_id=t.app_id AND lp.kind='lifetime_access' AND lp.state='live')
  ) SELECT operations.*,reads.read_at FROM operations LEFT JOIN billing_operator_notice_reads reads
    ON reads.user_uuid=? AND reads.notification_id=operations.id WHERE operations.created_at>=unixepoch()-2592000
    ORDER BY operations.created_at DESC,operations.id LIMIT 100`)
    .bind(...Array(4).fill(Number(scopes.includes('payments:refund'))),Number(scopes.includes('catalog:write')),uuid).all();
  return results;
}

function present(row) {
  return {...row,created_at:new Date(row.created_at*1000).toISOString(),important:Boolean(row.important),read:row.read_at!==null};
}

export async function notificationFeed(env, uuid, admin, summary) {
  if (admin) {
    const rows=await operatorFeed(env,uuid);
    if (!rows) return apiError('billing_admin_required',403);
    const unread=rows.filter(row=>row.read_at===null);
    return json({unread_count:unread.length,...(summary ? {items:unread.slice(0,8).map(present)} : {items:rows.slice(0,50).map(present)})});
  }
  const [list,count]=await Promise.all([
    env.DB.prepare(`SELECT notification_id AS id,category,title,body,important,created_at,read_at
      FROM billing_notifications WHERE user_uuid=? AND (?=0 OR read_at IS NULL)
      ORDER BY created_at DESC,notification_id LIMIT ?`).bind(uuid,Number(summary),summary?8:50).all(),
    env.DB.prepare('SELECT count(*) AS count FROM billing_notifications WHERE user_uuid=? AND read_at IS NULL').bind(uuid).first(),
  ]);
  return json({items:list.results.map(present),unread_count:count.count});
}

export async function markNotificationRead(request, env, uuid, admin) {
  const body=await readJsonBody(request,1024);
  if (!(body?.all===true && body.id===undefined) && !(body?.all===undefined && typeof body?.id==='string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(body.id))) {
    return apiError('invalid_notification_selection',400);
  }
  if (admin) {
    const rows=await operatorFeed(env,uuid);
    if (!rows) return apiError('billing_admin_required',403);
    const ids=rows.filter(row=>row.read_at===null && (body.all || row.id===body.id)).map(row=>row.id);
    if (ids.length) await env.DB.prepare(`INSERT OR IGNORE INTO billing_operator_notice_reads(user_uuid,notification_id)
      SELECT ?,value FROM json_each(?)`).bind(uuid,JSON.stringify(ids)).run();
    return json({marked:ids.length});
  }
  const result=await env.DB.prepare(`UPDATE billing_notifications SET read_at=unixepoch()
    WHERE user_uuid=? AND read_at IS NULL AND (? IS NULL OR notification_id=?)`).bind(uuid,body.id??null,body.id??null).run();
  return json({marked:result.meta.changes});
}
