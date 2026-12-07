import { accountPrincipal, apiError, billingAdminScopes, directorySearch, noStore, validWriteOrigin } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';

export async function hasAdminScope(env, userUuid, scope) {
  const scopes=await billingAdminScopes(env,userUuid);
  return scopes.includes(scope);
}

export async function manageBillingAccess(request,env,ingress) {
  if (!['GET','PUT'].includes(request.method)) return apiError('method_not_allowed',405);
  try {
    const administrator=await requireBillingAdmin(request,env,ingress,'owner');
    if (administrator instanceof Response) return administrator;
    if (request.method==='GET') {
      const grants=await env.DB.prepare(`SELECT user_uuid,scope,granted_at,revoked_at FROM billing_admin_roles
        ORDER BY user_uuid,scope LIMIT 100`).bind().all();
      return Response.json({items:grants.results,owner:'admin'},{headers:noStore});
    }
    const age=Math.floor(Date.now()/1000)-administrator.authenticatedAt;
    if (!Number.isSafeInteger(administrator.authenticatedAt) || age<0 || age>300) return apiError('recent_login_required',403);
    const body=await readJsonBody(request,2048);
    if (!body || typeof body.user_uuid!=='string' || !/^[A-Za-z0-9_-]{1,100}$/.test(body.user_uuid)
        || body.user_uuid==='admin' || !['catalog:write','payments:refund','storage:admin','grants:write','operations:read'].includes(body.scope)
        || typeof body.enabled!=='boolean' || typeof body.reason!=='string' || body.reason.trim().length<3 || body.reason.length>220) {
      return apiError('invalid_access_grant',400);
    }
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO billing_admin_roles(user_uuid,scope,revoked_at) VALUES (?,?,CASE WHEN ? THEN NULL ELSE unixepoch() END)
        ON CONFLICT(user_uuid,scope) DO UPDATE SET revoked_at=excluded.revoked_at,
        granted_at=CASE WHEN excluded.revoked_at IS NULL THEN unixepoch() ELSE granted_at END`)
        .bind(body.user_uuid,body.scope,Number(body.enabled)),
      env.DB.prepare('INSERT INTO billing_role_audit(id,actor,subject,scope,action,reason) VALUES (?,?,?,?,?,?)')
        .bind(crypto.randomUUID(),administrator.userUuid,body.user_uuid,body.scope,body.enabled?'grant':'revoke',body.reason.trim()),
    ]);
    return new Response(null,{status:204,headers:noStore});
  } catch { return apiError('access_grants_unavailable',503); }
}

export async function requireBillingAdmin(request, env, ingress, scope) {
  if (request.method !== 'GET' && !validWriteOrigin(request, ingress)) return apiError('invalid_origin', 403);
  const principal = await accountPrincipal(request, env, ingress);
  if (principal instanceof Response) return principal;
  return await hasAdminScope(env, principal.userUuid, scope) ? principal : apiError('billing_admin_required', 403);
}

export async function adminOverview(request, env, ingress) {
  const principal=await accountPrincipal(request,env,ingress);
  if (principal instanceof Response) return principal;
  try {
    const scopes=await billingAdminScopes(env,principal.userUuid);
    if (!scopes.length) return apiError('billing_admin_required',403);
    const db=env.DB;
    const stats={};
    if (scopes.includes('catalog:write')) {
      const list=await db.prepare('SELECT state,count(*) AS count FROM products GROUP BY state').all();
      stats.catalog=list.results;
    }
    if (scopes.includes('storage:admin')) {
      stats.storage=await db.prepare('SELECT COALESCE(sum(bytes),0) AS logical_bytes FROM storage_allocation_projection').first();
    }
    if (scopes.includes('payments:refund')) {
      const list=await db.prepare('SELECT payment_status,count(*) AS count FROM orders GROUP BY payment_status').all();
      stats.payments=list.results;
    }
    return Response.json(stats,{headers:noStore});
  } catch { return apiError('admin_overview_unavailable',503); }
}

// GET /v1/admin/directory?q=<name, email, username or exact ID> or ?ids=a,b — people picker for administrators.
export async function adminDirectory(request, env, ingress) {
  if (request.method !== 'GET') return apiError('method_not_allowed', 405);
  const principal = await accountPrincipal(request, env, ingress);
  if (principal instanceof Response) return principal;
  const scopes = await billingAdminScopes(env, principal.userUuid);
  if (!scopes.includes('owner') && !scopes.includes('operations:read') && !scopes.includes('grants:write')) return apiError('billing_admin_required', 403);
  const params = new URL(request.url).searchParams;
  const query = (params.get('q') ?? '').trim().slice(0, 100);
  const ids = (params.get('ids') ?? '').split(',').map(id => id.trim()).filter(id => /^[A-Za-z0-9_-]{1,128}$/.test(id)).slice(0, 50);
  try { return await directorySearch(env, ingress, principal, ids.length ? { ids } : { query }); }
  catch { return apiError('directory_unavailable', 503); }
}
