// Registration Gifts: signup campaigns and one-time campaign codes, administered in Billing.
// AuthCenter only reserves a code during account creation and reports the durable signup fact
// (see signup-gift-service.mjs); grants are applied by fulfillSignupGifts.
import { apiError, noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { requireScope } from './operations.mjs';

const json = (value, status = 200) => Response.json(value, { status, headers: noStore });
const epoch = () => Math.floor(Date.now() / 1000);
const campaignPattern = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const appPattern = /^[A-Za-z0-9_-]{1,96}$/;
const validReason = value => typeof value === 'string' && value.trim().length >= 3 && value.length <= 300;
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const sha256 = async value => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
const codeAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return 'ag_' + Array.from(bytes, byte => codeAlphabet[byte & 63]).join('');
}

async function audit(env, actor, action, target, reason, detail) {
  await env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), actor, action, null, target, reason, detail ? JSON.stringify(detail) : null).run();
}

async function listCampaigns(env) {
  const { results } = await env.DB.prepare(`SELECT c.campaign_id, c.label, c.version, c.capacity, c.enabled, c.benefits_json, c.updated_at,
      (SELECT COUNT(*) FROM signup_gift_claims r WHERE r.campaign_id=c.campaign_id AND r.state<>'released') AS claimed,
      (SELECT COUNT(*) FROM signup_gift_claims r WHERE r.campaign_id=c.campaign_id AND r.state='fulfilled') AS fulfilled,
      (SELECT COUNT(*) FROM signup_gift_claims r WHERE r.campaign_id=c.campaign_id AND r.state='reconcile_required') AS reconcile_required,
      (SELECT COUNT(*) FROM signup_gift_codes k WHERE k.campaign_id=c.campaign_id AND k.revoked_at IS NULL AND k.expires_at>unixepoch()
        AND NOT EXISTS (SELECT 1 FROM signup_gift_claims u WHERE u.code_hash=k.code_hash AND u.state<>'released')) AS active_codes
    FROM signup_gift_campaigns c ORDER BY COALESCE(c.updated_at,0) DESC, c.campaign_id`).all();
  return results.map(row => ({ ...row, enabled: row.enabled === 1, lifetime_app_ids: JSON.parse(row.benefits_json).lifetime_app_ids ?? [], benefits_json: undefined }));
}

async function validateApps(env, ids) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 32 || new Set(ids).size !== ids.length
      || ids.some(id => typeof id !== 'string' || !appPattern.test(id) || id === 'billing')) return 'invalid_gift_apps';
  const placeholders = ids.map(() => '?').join(',');
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM registered_apps WHERE app_id IN (${placeholders})
    AND status='active' AND access_model='lifetime'`).bind(...ids).first();
  return row.n === ids.length ? null : 'gift_app_not_lifetime';
}

async function saveCampaign(env, principal, body) {
  if (!validReason(body.reason)) return apiError('audit_reason_required', 400);
  const campaignId = body.campaign_id;
  if (typeof campaignId !== 'string' || !campaignPattern.test(campaignId)) return apiError('invalid_campaign_id', 400);
  if (!Number.isSafeInteger(body.capacity) || body.capacity < 0 || body.capacity > 1_000_000) return apiError('invalid_capacity', 400);
  if (typeof body.enabled !== 'boolean') return apiError('invalid_request', 400);
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : '';
  const appProblem = await validateApps(env, body.lifetime_app_ids);
  if (appProblem) return apiError(appProblem, 400);
  const benefits = JSON.stringify({ lifetime_app_ids: body.lifetime_app_ids });
  const at = epoch();
  const existing = await env.DB.prepare('SELECT version FROM signup_gift_campaigns WHERE campaign_id=?').bind(campaignId).first();
  if (!existing) {
    if (body.expected_version !== undefined && body.expected_version !== 0) return apiError('campaign_version_conflict', 409);
    await env.DB.prepare(`INSERT INTO signup_gift_campaigns (campaign_id,version,capacity,enabled,benefits_json,label,updated_at,updated_by)
      VALUES (?,1,?,?,?,?,?,?)`).bind(campaignId, body.capacity, body.enabled ? 1 : 0, benefits, label, at, principal.userUuid).run();
  } else {
    if (body.expected_version !== existing.version) return apiError('campaign_version_conflict', 409);
    // Claims snapshot benefits at reservation, so a new version never changes gifts already reserved.
    const changed = await env.DB.prepare(`UPDATE signup_gift_campaigns SET version=version+1, capacity=?, enabled=?, benefits_json=?,
      label=?, updated_at=?, updated_by=? WHERE campaign_id=? AND version=?`)
      .bind(body.capacity, body.enabled ? 1 : 0, benefits, label, at, principal.userUuid, campaignId, existing.version).run();
    if (!changed.meta?.changes) return apiError('campaign_version_conflict', 409);
  }
  await audit(env, principal.userUuid, existing ? 'registration_gift.update' : 'registration_gift.create', campaignId, body.reason.trim(),
    { capacity: body.capacity, enabled: body.enabled, lifetime_app_ids: body.lifetime_app_ids });
  return json({ ok: true, campaign_id: campaignId, version: existing ? existing.version + 1 : 1 });
}

async function issueCodes(env, principal, campaignId, body) {
  if (!validReason(body.reason)) return apiError('audit_reason_required', 400);
  const campaign = await env.DB.prepare('SELECT enabled FROM signup_gift_campaigns WHERE campaign_id=?').bind(campaignId).first();
  if (!campaign) return apiError('campaign_not_found', 404);
  const count = body.count;
  const now = epoch();
  const notBefore = body.not_before ?? now;
  const expiresAt = body.expires_at;
  if (!Number.isSafeInteger(count) || count < 1 || count > 200) return apiError('invalid_code_count', 400);
  if (!Number.isSafeInteger(notBefore) || !Number.isSafeInteger(expiresAt) || expiresAt <= notBefore || expiresAt <= now
      || expiresAt > now + 366 * 86400) return apiError('invalid_code_window', 400);
  const codes = Array.from({ length: count }, newCode);
  const hashes = await Promise.all(codes.map(sha256));
  await env.DB.batch(hashes.map((hash, index) => env.DB.prepare(`INSERT INTO signup_gift_codes
    (code_hash,campaign_id,not_before,expires_at,revoked_at,code_hint,created_at,created_by) VALUES (?,?,?,?,NULL,?,?,?)`)
    .bind(hash, campaignId, notBefore, expiresAt, codes[index].slice(-4), now, principal.userUuid)));
  await audit(env, principal.userUuid, 'registration_gift.codes_issue', campaignId, body.reason.trim(), { count, not_before: notBefore, expires_at: expiresAt });
  // Plaintext codes are returned once and never stored or logged.
  return json({ ok: true, codes, expires_at: expiresAt, campaign_enabled: campaign.enabled === 1 });
}

async function listCodes(env, campaignId) {
  const { results } = await env.DB.prepare(`SELECT substr(code_hash,1,16) AS code_id, code_hint, not_before, expires_at, revoked_at, created_at,
      CASE WHEN EXISTS (SELECT 1 FROM signup_gift_claims u WHERE u.code_hash=signup_gift_codes.code_hash AND u.state<>'released' AND u.revoked_at IS NULL) THEN 'used'
        WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at<=unixepoch() THEN 'expired'
        WHEN not_before>unixepoch() THEN 'scheduled' ELSE 'active' END AS state
    FROM signup_gift_codes WHERE campaign_id=? ORDER BY COALESCE(created_at,0) DESC LIMIT 500`).bind(campaignId).all();
  return results;
}

async function revokeCodes(env, principal, campaignId, body) {
  if (!validReason(body.reason)) return apiError('audit_reason_required', 400);
  const ids = body.code_ids;
  const all = body.all_active === true;
  if (!all && (!Array.isArray(ids) || ids.length < 1 || ids.length > 500 || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{16}$/.test(id)))) {
    return apiError('invalid_code_ids', 400);
  }
  const at = epoch();
  const scope = all ? '1' : `substr(code_hash,1,16) IN (SELECT value FROM json_each(?))`;
  const scopeArgs = all ? [] : [JSON.stringify(ids)];
  // Redeemed codes too (include_redeemed): the claims made with them are revoked, the App access they granted ends and
  // anything not yet delivered is dropped. Access the person has from purchases or other gifts is not touched.
  let grantsEnded = 0; let claimsRevoked = 0;
  if (body.include_redeemed === true) {
    const claims = `SELECT c.campaign_id, c.signup_id FROM signup_gift_claims c WHERE c.campaign_id=? AND c.revoked_at IS NULL
      AND c.state IN ('committed','fulfilled') AND c.code_hash IN (SELECT code_hash FROM signup_gift_codes WHERE campaign_id=? AND ${scope})`;
    const [ended, , claimed] = await env.DB.batch([
      env.DB.prepare(`UPDATE app_entitlements SET revoked_at=? WHERE source='registration_gift' AND revoked_at IS NULL
        AND source_event_id IN (SELECT json_array(campaign_id, signup_id) FROM (${claims}))`).bind(at, campaignId, campaignId, ...scopeArgs),
      env.DB.prepare(`UPDATE signup_gift_outbox SET delivered_at=? WHERE delivered_at IS NULL
        AND json_array(campaign_id, signup_id) IN (SELECT json_array(campaign_id, signup_id) FROM (${claims}))`).bind(at, campaignId, campaignId, ...scopeArgs),
      env.DB.prepare(`UPDATE signup_gift_claims SET revoked_at=?, updated_at=? WHERE json_array(campaign_id, signup_id) IN
        (SELECT json_array(campaign_id, signup_id) FROM (${claims}))`).bind(at, at, campaignId, campaignId, ...scopeArgs),
    ]);
    grantsEnded = ended.meta?.changes ?? 0; claimsRevoked = claimed.meta?.changes ?? 0;
  }
  const result = await env.DB.prepare(`UPDATE signup_gift_codes SET revoked_at=? WHERE campaign_id=? AND revoked_at IS NULL AND ${scope}`)
    .bind(at, campaignId, ...scopeArgs).run();
  const revoked = result.meta?.changes ?? 0;
  await audit(env, principal.userUuid, 'registration_gift.codes_revoke', campaignId, body.reason.trim(), { revoked, all_active: all, include_redeemed: body.include_redeemed === true, claims_revoked: claimsRevoked, grants_ended: grantsEnded });
  return json({ ok: true, revoked, claims_revoked: claimsRevoked, grants_ended: grantsEnded });
}

export async function registrationGiftsAdmin(path, request, env, ingress) {
  if (!path.startsWith('/v1/admin/registration-gifts')) return null;
  const match = /^\/v1\/admin\/registration-gifts(?:\/([a-z0-9][a-z0-9_-]{2,63})\/(codes|codes\/revoke))?$/.exec(path);
  if (!match) return apiError('not_found', 404);
  const write = request.method !== 'GET';
  if (write && request.method !== 'POST') return apiError('method_not_allowed', 405);
  const principal = await requireScope(request, env, ingress, write ? 'grants:write' : 'operations:read');
  if (principal instanceof Response) return principal;
  if (!match[1]) {
    if (!write) return json({ items: await listCampaigns(env), signup_gifts_enabled: env.SIGNUP_GIFTS_ENABLED === 'true' });
    const body = await readJsonBody(request, 8192);
    return body ? saveCampaign(env, principal, body) : apiError('invalid_request', 400);
  }
  if (match[2] === 'codes' && !write) return json({ items: await listCodes(env, match[1]) });
  const body = await readJsonBody(request, 16384);
  if (!body) return apiError('invalid_request', 400);
  return match[2] === 'codes' ? issueCodes(env, principal, match[1], body) : revokeCodes(env, principal, match[1], body);
}
