import { storageStatus } from './storage-overage.mjs';
import { accountOrigin, accountPrincipal, apiError, billingAdminScopes, billingProfile, defaultWorkspace, noStore, validWriteOrigin } from './account-session.mjs';
import { userQuotaCall } from './quota/user-quota.mjs';
import { readJsonBody } from './json-body.mjs';
import { portalAvailable } from './stripe/portal.mjs';
import { storageLimit } from './storage-control.mjs';
import { notificationFeed, markNotificationRead } from './notifications.mjs';

const known = new Map([
  ['/v1/me/session', ['GET']],
  ['/v1/me/profile', ['GET']],
  ['/v1/me/avatar', ['GET']],
  ['/v1/me/usage', ['GET']],
  ['/v1/me/storage-status', ['GET']],
  ['/v1/me/entitlements', ['GET']],
  ['/v1/me/notifications', ['GET']],
  ['/v1/me/notifications/read', ['POST']],
  ['/v1/me/notification-preferences', ['GET','PUT']],
]);

const json = value => Response.json(value, { headers: noStore });
const epoch = () => Math.floor(Date.now() / 1000);

export async function entitlements(env, userUuid) {
  const { results } = await env.DB.prepare(`
    SELECT e.entitlement_id, a.app_id, 1 AS access, a.access_model, e.source, e.permanent, e.valid_until, COALESCE((SELECT json_extract(c.config_json,'$.app_name') FROM billing_app_version_commands c WHERE c.app_id=a.app_id ORDER BY c.revision DESC LIMIT 1),(SELECT name FROM products p WHERE p.app_id=a.app_id ORDER BY p.generation DESC LIMIT 1)) AS app_name
    FROM app_entitlements e JOIN registered_apps a ON a.app_id = e.app_id AND a.status = 'active'
    WHERE e.user_uuid = ? AND e.revoked_at IS NULL AND a.app_id <> 'billing' -- platform plans are listed under Subscriptions
      AND (e.permanent = 1 OR e.valid_until > ? OR (a.access_model = 'restricted' AND e.valid_until IS NULL))
    UNION ALL
    SELECT NULL, a.app_id, 1, a.access_model, 'free', 0, NULL, COALESCE((SELECT json_extract(c.config_json,'$.app_name') FROM billing_app_version_commands c WHERE c.app_id=a.app_id ORDER BY c.revision DESC LIMIT 1),(SELECT name FROM products p WHERE p.app_id=a.app_id ORDER BY p.generation DESC LIMIT 1)) AS app_name
    FROM registered_apps a WHERE a.access_model = 'free' AND a.status = 'active'
    ORDER BY app_id, entitlement_id
  `).bind(userUuid, epoch()).all();
  return json({ items: results.map(row => ({ ...row, access: true, permanent: Boolean(row.permanent) })) });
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
  const principal = await accountPrincipal(request, env, ingress, { allowBearer: request.method === 'GET'
    && !['/v1/me/profile','/v1/me/avatar'].includes(path) });
  if (principal instanceof Response) return principal;
  const { userUuid } = principal;
  try {
    if (path==='/v1/me/profile') return await billingProfile(env,ingress,principal);
    if (path==='/v1/me/avatar') {
      if (userUuid==='admin' || !/^[A-Za-z0-9_-]{1,128}$/.test(userUuid) || !env.AUTH_SERVICE) return apiError('avatar_not_found',404);
      const root=new URL(env.AUTH_SERVER_ORIGIN);
      const source=await env.AUTH_SERVICE.fetch(new Request(new URL('/api/avatar/'+encodeURIComponent(userUuid),root),{
        redirect:'manual',signal:AbortSignal.timeout(5000),
      }));
      const contentType=source.headers.get('content-type')?.split(';')[0];
      if (!source.ok || !['image/jpeg','image/png','image/webp','image/gif','image/avif'].includes(contentType)) {
        await source.body?.cancel();
        return apiError('avatar_not_found',404);
      }
      return new Response(source.body,{headers:{...noStore,'content-type':contentType,'x-content-type-options':'nosniff'}});
    }
    if (path === '/v1/me/session') {
      const scopes=principal.bearer ? [] : await billingAdminScopes(env,userUuid);
      return json({ authenticated:true, user_uuid:userUuid, principal_kind:scopes.length?'admin':'user',
        workspace:defaultWorkspace(principal,scopes),admin_scopes:scopes,account_origin:accountOrigin(env,ingress),
        ...(scopes.includes('catalog:write')?{catalog_admin:true}:{}),
        ...(scopes.includes('storage:admin')?{storage_admin:true}:{}),
        ...(!principal.bearer && userUuid!=='admin' && await portalAvailable(env,userUuid)?{portal_available:true}:{}) });
    }
    if (path === '/v1/me/notifications' || path === '/v1/me/notifications/read') {
      const query=new URL(request.url).searchParams;
      const operator=userUuid==='admin' || query.get('operator')==='1';
      if (operator && principal.bearer) return apiError('billing_admin_required',403);
      return request.method==='POST' ? await markNotificationRead(request,env,userUuid,operator)
        : await notificationFeed(env,userUuid,operator,query.get('summary')==='1');
    }
    if (userUuid==='admin') return apiError('personal_account_required',403);
    if (path === '/v1/me/usage') return await userQuotaCall(env, userUuid, 'snapshot',
      { storage_limit_bytes:await storageLimit(env,userUuid) });
    if (path === '/v1/me/entitlements') return await entitlements(env, userUuid);
    if (path === '/v1/me/storage-status') return Response.json(await storageStatus(env, userUuid), { headers: { 'cache-control': 'no-store' } });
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
