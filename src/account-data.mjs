import { accountPrincipal, apiError, billingAdminScopes, defaultWorkspace, noStore, validWriteOrigin } from './account-session.mjs';
import { userQuotaCall } from './quota/user-quota.mjs';
import { readJsonBody } from './json-body.mjs';
import { portalAvailable } from './stripe/portal.mjs';
import { storageLimit } from './storage-control.mjs';

const known = new Map([
  ['/v1/me/session', ['GET']],
  ['/v1/me/usage', ['GET']],
  ['/v1/me/entitlements', ['GET']],
  ['/v1/me/notifications', ['GET']],
  ['/v1/me/notifications/read', ['POST']],
  ['/v1/me/notification-preferences', ['GET','PUT']],
]);

const json = value => Response.json(value, { headers: noStore });
const epoch = () => Math.floor(Date.now() / 1000);

async function entitlements(env, userUuid) {
  const { results } = await env.DB.prepare(`
    SELECT e.entitlement_id, a.app_id, 1 AS access, a.access_model, e.source, e.permanent, e.valid_until
    FROM app_entitlements e JOIN registered_apps a ON a.app_id = e.app_id AND a.status = 'active'
    WHERE e.user_uuid = ? AND e.revoked_at IS NULL
      AND (e.permanent = 1 OR e.valid_until > ? OR (a.access_model = 'restricted' AND e.valid_until IS NULL))
    UNION ALL
    SELECT NULL, a.app_id, 1, a.access_model, 'free', 0, NULL
    FROM registered_apps a WHERE a.access_model = 'free' AND a.status = 'active'
    ORDER BY app_id, entitlement_id
  `).bind(userUuid, epoch()).all();
  return json({ items: results.map(row => ({ ...row, access: true, permanent: Boolean(row.permanent) })) });
}

async function notifications(env, userUuid) {
  const [list, count] = await Promise.all([
    env.DB.prepare(`SELECT notification_id AS id, category, title, body, important, created_at, read_at
      FROM billing_notifications WHERE user_uuid = ? ORDER BY created_at DESC, notification_id LIMIT 50`).bind(userUuid).all(),
    env.DB.prepare('SELECT count(*) AS count FROM billing_notifications WHERE user_uuid = ? AND read_at IS NULL').bind(userUuid).first(),
  ]);
  return json({ items: list.results.map(item => ({ ...item, created_at: new Date(item.created_at * 1000).toISOString(),
    important: Boolean(item.important), read: item.read_at !== null })), unread_count: count.count });
}

async function preferences(env, userUuid) {
  const row = await env.DB.prepare('SELECT email_usage, email_app_updates FROM billing_notification_preferences WHERE user_uuid = ?')
    .bind(userUuid).first();
  return json({ preferences: { in_app_enabled: true, transactional_email: true,
    usage_email: Boolean(row?.email_usage), app_release_email: Boolean(row?.email_app_updates) } });
}

export async function accountData(path, request, env, ingress) {
  const methods = known.get(path);
  if (!methods) return null;
  if (!methods.includes(request.method)) return apiError('method_not_allowed', 405);
  if (request.method !== 'GET' && !validWriteOrigin(request, ingress)) return apiError('invalid_origin', 403);
  const principal = await accountPrincipal(request, env, ingress, { allowBearer: request.method === 'GET' });
  if (principal instanceof Response) return principal;
  const { userUuid } = principal;
  try {
    if (path === '/v1/me/session') {
      const scopes=principal.bearer ? [] : await billingAdminScopes(env,userUuid);
      return json({ authenticated:true, user_uuid:userUuid, principal_kind:scopes.length?'admin':'user',
        workspace:defaultWorkspace(principal,scopes),admin_scopes:scopes,
        ...(scopes.includes('catalog:write')?{catalog_admin:true}:{}),
        ...(scopes.includes('storage:admin')?{storage_admin:true}:{}),
        ...(!principal.bearer && userUuid!=='admin' && await portalAvailable(env,userUuid)?{portal_available:true}:{}) });
    }
    if (userUuid==='admin') return apiError('personal_account_required',403);
    if (path === '/v1/me/usage') return await userQuotaCall(env, userUuid, 'snapshot',
      { storage_limit_bytes:await storageLimit(env,userUuid) });
    if (path === '/v1/me/entitlements') return await entitlements(env, userUuid);
    if (path === '/v1/me/notifications') return await notifications(env, userUuid);
    if (path === '/v1/me/notifications/read') {
      const body=await readJsonBody(request,1024);
      if (!(body?.all===true && body.id===undefined) && !(body?.all===undefined && typeof body?.id==='string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(body.id))) {
        return apiError('invalid_notification_selection',400);
      }
      const result=await env.DB.prepare(`UPDATE billing_notifications SET read_at=?
        WHERE user_uuid=? AND read_at IS NULL AND (? IS NULL OR notification_id=?)`)
        .bind(epoch(),userUuid,body.id??null,body.id??null).run();
      return json({marked:result.meta.changes});
    }
    if (request.method === 'PUT') {
      const body = await readJsonBody(request, 2048);
      if (typeof body?.usage_email !== 'boolean' || typeof body?.app_release_email !== 'boolean') return apiError('invalid_preferences', 400);
      await env.DB.prepare(`INSERT INTO billing_notification_preferences (user_uuid, email_usage, email_app_updates, updated_at)
        VALUES (?, ?, ?, ?) ON CONFLICT(user_uuid) DO UPDATE SET email_usage = excluded.email_usage,
        email_app_updates = excluded.email_app_updates, updated_at = excluded.updated_at`)
        .bind(userUuid, Number(body.usage_email), Number(body.app_release_email), epoch()).run();
    }
    return await preferences(env, userUuid);
  } catch { return apiError('account_data_unavailable', 503); }
}
