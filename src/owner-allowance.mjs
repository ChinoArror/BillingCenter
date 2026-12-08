// The platform Owner account ("admin") has default access to every App (AuthCenter), and its AI allowance and storage
// capacity are set here by the Owner instead of coming from purchases. GET returns the settings with current usage;
// PUT saves a new version (Owner only, audit reason) and applies it: the AI allowance through the quota object
// (same versioned path as plan allowances) and storage as one capacity grant for the Owner account.
import { apiError, noStore } from './account-session.mjs';
import { requireScope } from './operations.mjs';
import { readJsonBody } from './json-body.mjs';
import { syncAiAllowance, validAllowance } from './ai-allowance.mjs';
import { storageLimit } from './storage-control.mjs';
import { userQuotaCall } from './quota/user-quota.mjs';

const MAX_UNITS = 1_000_000_000_000;
const MAX_BYTES = 100 * 1024 ** 4;
const unitsOk = v => Number.isSafeInteger(v) && v >= 0 && v <= MAX_UNITS;

async function read(env) {
  const settings = await env.DB.prepare('SELECT session_units, weekly_units, storage_bytes, version, reason, updated_by, updated_at FROM owner_allowance WHERE id = 1').first();
  const assignment = await env.DB.prepare('SELECT version, session_units, weekly_units, state, applied_at FROM ai_allowance_assignments WHERE user_uuid = ?').bind('admin').first();
  const used = await env.DB.prepare('SELECT COALESCE(SUM(bytes),0) AS bytes FROM storage_allocation_projection WHERE user_uuid = ?').bind('admin').first();
  const snapshot = await userQuotaCall(env, 'admin', 'snapshot', {}).then(r => r.ok ? r.json() : null).catch(() => null);
  return { settings: settings ?? { session_units: 0, weekly_units: 0, storage_bytes: 0, version: 0 }, applied: assignment ?? null,
    storage: { limit_bytes: await storageLimit(env, 'admin'), used_bytes: used?.bytes ?? 0 }, usage: snapshot };
}

export async function ownerAllowanceAdmin(path, request, env, ingress) {
  if (path !== '/v1/admin/owner-allowance') return null;
  if (!['GET', 'PUT'].includes(request.method)) return apiError('method_not_allowed', 405);
  const principal = await requireScope(request, env, ingress, 'owner');
  if (principal instanceof Response) return principal;
  if (!principal.scopes.includes('owner')) return apiError('billing_admin_required', 403);
  try {
    if (request.method === 'GET') return Response.json(await read(env), { headers: noStore });
    const body = await readJsonBody(request, 4096);
    const { session_units: session, weekly_units: weekly, storage_bytes: bytes, expected_version: expected } = body ?? {};
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (!unitsOk(session) || !unitsOk(weekly) || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_BYTES || !Number.isSafeInteger(expected)) return apiError('invalid_owner_allowance', 400);
    if ((session || weekly) && validAllowance({ session_units: session, weekly_units: weekly }) === null) return apiError('invalid_owner_allowance', 400);
    if (reason.length < 3 || reason.length > 300) return apiError('audit_reason_required', 400);
    const now = Math.floor(Date.now() / 1000);
    const saved = await env.DB.prepare(`INSERT INTO owner_allowance (id, session_units, weekly_units, storage_bytes, version, reason, updated_by, updated_at)
      SELECT 1, ?, ?, ?, ?, ?, ?, ? WHERE COALESCE((SELECT version FROM owner_allowance WHERE id = 1), 0) = ?
      ON CONFLICT(id) DO UPDATE SET session_units = excluded.session_units, weekly_units = excluded.weekly_units, storage_bytes = excluded.storage_bytes,
        version = excluded.version, reason = excluded.reason, updated_by = excluded.updated_by, updated_at = excluded.updated_at
        WHERE owner_allowance.version = ?`)
      .bind(session, weekly, bytes, expected + 1, reason, principal.userUuid, now, expected, expected).run();
    if (!saved.meta.changes) return apiError('owner_allowance_conflict', 409);
    await env.DB.batch([
      bytes > 0
        ? env.DB.prepare(`INSERT INTO storage_capacity_grants (grant_id, user_uuid, bytes, expires_at, revoked_at) VALUES ('owner-allowance', 'admin', ?, NULL, NULL)
            ON CONFLICT(grant_id) DO UPDATE SET bytes = excluded.bytes, revoked_at = NULL`).bind(bytes)
        : env.DB.prepare(`UPDATE storage_capacity_grants SET revoked_at = ? WHERE grant_id = 'owner-allowance' AND revoked_at IS NULL`).bind(now),
      env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
        .bind(crypto.randomUUID(), principal.userUuid, 'owner_allowance_updated', 'admin', 'admin', reason, JSON.stringify({ session_units: session, weekly_units: weekly, storage_bytes: bytes, version: expected + 1 })),
    ]);
    await syncAiAllowance(env, 'admin', now);
    return Response.json(await read(env), { headers: noStore });
  } catch { return apiError('owner_allowance_unavailable', 503); }
}
