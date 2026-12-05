import { accountPrincipal, apiError, validWriteOrigin } from './account-session.mjs';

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
