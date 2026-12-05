import { accountPrincipal, apiError, billingAdminScopes, noStore, validWriteOrigin } from './account-session.mjs';

export async function hasAdminScope(env, userUuid, scope) {
  const item = await env.DB.prepare(`SELECT 1 AS allowed FROM billing_admin_roles
    WHERE user_uuid = ? AND scope = ? AND revoked_at IS NULL`).bind(userUuid, scope).first();
  return item?.allowed === 1;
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
