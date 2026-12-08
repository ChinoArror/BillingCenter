// Administrator contact details shown when an account or App access is on hold (Auth Center sign-in and access pages).
// GET /v1/public/support-contact is public (it is meant to be shown to people who cannot sign in);
// GET/PUT /v1/admin/support-contact is Owner only, versioned and audited.
import { apiError, noStore } from './account-session.mjs';
import { requireScope } from './operations.mjs';
import { readJsonBody } from './json-body.mjs';

const fallback = { heading: 'Contact the administrator', message: 'If you think this is a mistake, contact the administrator.', email: null, url: null, hours: null, version: 0 };
const text = (v, max) => typeof v === 'string' && v.trim().length <= max ? v.trim() : null;

export async function readSupportContact(env) {
  const row = await env.DB.prepare('SELECT heading, message, email, url, hours, version, updated_at FROM support_contact WHERE id = 1').first().catch(() => null);
  return row ?? fallback;
}

export async function supportContactRoute(path, request, env, ingress) {
  if (path === '/v1/public/support-contact') {
    if (request.method !== 'GET') return apiError('method_not_allowed', 405);
    const { heading, message, email, url, hours } = await readSupportContact(env);
    return Response.json({ heading, message, email, url, hours }, { headers: { 'cache-control': 'public, max-age=60' } });
  }
  if (path !== '/v1/admin/support-contact') return null;
  if (!['GET', 'PUT'].includes(request.method)) return apiError('method_not_allowed', 405);
  const principal = await requireScope(request, env, ingress, 'owner');
  if (principal instanceof Response) return principal;
  if (!principal.scopes.includes('owner')) return apiError('billing_admin_required', 403);
  try {
    if (request.method === 'GET') return Response.json(await readSupportContact(env), { headers: noStore });
    const body = await readJsonBody(request, 4096);
    const heading = text(body?.heading, 80), message = text(body?.message, 500);
    const email = body?.email ? text(body.email, 254) : '', url = body?.url ? text(body.url, 300) : '', hours = body?.hours ? text(body.hours, 120) : '';
    const reason = text(body?.reason, 300);
    if (!heading || !message || email === null || url === null || hours === null || !Number.isSafeInteger(body?.expected_version)) return apiError('invalid_support_contact', 400);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return apiError('invalid_support_email', 400);
    if (url && !/^https:\/\/[^\s]+$/.test(url)) return apiError('invalid_support_url', 400);
    if (!email && !url) return apiError('support_contact_required', 400);
    if (!reason || reason.length < 3) return apiError('audit_reason_required', 400);
    const now = Math.floor(Date.now() / 1000);
    const saved = await env.DB.prepare(`INSERT INTO support_contact (id, heading, message, email, url, hours, version, updated_by, updated_at)
      SELECT 1, ?, ?, ?, ?, ?, ?, ?, ? WHERE COALESCE((SELECT version FROM support_contact WHERE id = 1), 0) = ?
      ON CONFLICT(id) DO UPDATE SET heading = excluded.heading, message = excluded.message, email = excluded.email, url = excluded.url,
        hours = excluded.hours, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at
        WHERE support_contact.version = ?`)
      .bind(heading, message, email || null, url || null, hours || null, body.expected_version + 1, principal.userUuid, now, body.expected_version, body.expected_version).run();
    if (!saved.meta.changes) return apiError('support_contact_conflict', 409);
    await env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), principal.userUuid, 'support_contact_updated', null, 'support-contact', reason, JSON.stringify({ version: body.expected_version + 1 })).run();
    return Response.json(await readSupportContact(env), { headers: noStore });
  } catch { return apiError('support_contact_unavailable', 503); }
}
