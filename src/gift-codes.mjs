// Gift codes: a batch of one-time codes for a saved gift. Redeeming a code gives the person that gift (an ordinary admin
// gift, source 'gift_code'), so delivery, revocation and audit work as for any gift.
//   Admin  POST /v1/admin/gift-codes                       create a batch (saved gift + version, count, expiry, label)
//          GET  /v1/admin/gift-codes                       batches with counts
//          GET  /v1/admin/gift-codes/<batch>               the batch with every full code and its status
//          GET  /v1/admin/gift-codes/<batch>/export        CSV: code, status, created, redeemed
//          POST /v1/admin/gift-codes/<batch>/revoke        disable unredeemed codes and revoke redeemed codes' gifts
//          POST /v1/admin/gift-codes/<batch>/codes/<id>/revoke   one code
//   Person POST /v1/me/gift-codes/redeem, GET /v1/me/gift-codes
// Codes are stored as a SHA-256 hash (to redeem) and AES-GCM encrypted with GIFT_CODE_KEY (so administrators can view
// and export them at any time). Redeeming never needs the key.
import { accountPrincipal, apiError, noStore, validWriteOrigin } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { createGift, fulfillGift, normalizeComponents } from './gifts.mjs';
import { resolveExpiry } from './gift-library.mjs';
import { revokeGift } from './gift-revoke.mjs';

const json = (value, status = 200) => Response.json(value, { status, headers: noStore });
const epoch = () => Math.floor(Date.now() / 1000);
const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const keyPattern = /^[A-Za-z0-9_.:-]{8,160}$/;
const templatePattern = /^gt_[a-f0-9]{32}$/;
const batchPattern = /^gcb_[a-f0-9]{32}$/;
const codeIdPattern = /^gcd_[a-f0-9]{32}$/;
const validReason = value => typeof value === 'string' && value.trim().length >= 3 && value.length <= 300;
const maxFailuresPerHour = 10;

// ---- codes ----
export function normalizeCode(value) {
  if (typeof value !== 'string') return null;
  const clean = value.toUpperCase().replace(/[\s-]/g, '');
  return clean.length === 16 && [...clean].every(ch => alphabet.includes(ch)) ? clean : null;
}
export const displayCode = code => code.match(/.{4}/g).join('-');
function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  // 256 is not a multiple of 31; rejection sampling keeps every character equally likely.
  let out = '';
  for (let i = 0; out.length < 16; i++) {
    const byte = i < bytes.length ? bytes[i] : crypto.getRandomValues(new Uint8Array(1))[0];
    if (byte < 248) out += alphabet[byte % alphabet.length];
  }
  return out;
}
async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
const b64 = bytes => btoa(String.fromCharCode(...bytes));
const unb64 = text => Uint8Array.from(atob(text), ch => ch.charCodeAt(0));
async function cipherKey(env) {
  const raw = typeof env.GIFT_CODE_KEY === 'string' ? (() => { try { return unb64(env.GIFT_CODE_KEY.replace(/-/g, '+').replace(/_/g, '/')); } catch { return null; } })() : null;
  if (!raw || raw.length !== 32) return null;
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(key, code) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(code)));
  return b64(iv) + '.' + b64(sealed);
}
async function open(key, cipher) {
  try {
    const [iv, data] = cipher.split('.').map(unb64);
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data));
  } catch { return null; }
}

async function audit(env, actor, action, target, reason, detail) {
  await env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), actor, action, null, target, reason ?? null, detail ? JSON.stringify(detail) : null).run();
}

async function templateVersion(env, templateId, version) {
  return env.DB.prepare(`SELECT t.template_id, t.name, t.state, v.version, v.components_json FROM gift_templates t
    JOIN gift_template_versions v ON v.template_id = t.template_id AND v.version = COALESCE(?, t.current_version) WHERE t.template_id = ?`)
    .bind(version ?? null, templateId).first();
}

// ---- administration ----
async function createBatch(env, principal, body) {
  if (typeof body?.command_key !== 'string' || !keyPattern.test(body.command_key)) return apiError('invalid_command_key', 400);
  if (!validReason(body.reason)) return apiError('reason_required', 400);
  if (typeof body.label !== 'string' || !body.label.trim() || body.label.trim().length > 80) return apiError('invalid_code_label', 400);
  if (!Number.isSafeInteger(body.count) || body.count < 1 || body.count > 1000) return apiError('invalid_code_count', 400);
  const expires = body.expires_at ?? null;
  if (expires !== null && !(Number.isSafeInteger(expires) && expires > epoch() && expires < epoch() + 3 * 366 * 86400)) return apiError('invalid_code_expiry', 400);
  if (!templatePattern.test(body.template_id ?? '')) return apiError('gift_template_not_found', 404);
  const template = await templateVersion(env, body.template_id, Number.isSafeInteger(body.template_version) ? body.template_version : null);
  if (!template) return apiError('gift_template_not_found', 404);
  if (template.state !== 'active') return apiError('gift_template_archived', 409);
  const existing = await env.DB.prepare('SELECT batch_id FROM gift_code_batches WHERE command_key = ?').bind(body.command_key).first();
  if (existing) return json({ batch_id: existing.batch_id, duplicate: true });
  const key = await cipherKey(env);
  if (!key) return apiError('gift_codes_unavailable', 503);
  const batchId = 'gcb_' + crypto.randomUUID().replaceAll('-', '');
  const writes = [env.DB.prepare(`INSERT INTO gift_code_batches (batch_id,command_key,label,template_id,template_version,code_count,expires_at,created_by,reason)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(batchId, body.command_key, body.label.trim(), template.template_id, template.version, body.count, expires, principal.userUuid, body.reason.trim())];
  for (let i = 0; i < body.count; i++) {
    const code = newCode();
    writes.push(env.DB.prepare('INSERT INTO gift_codes (code_id,batch_id,code_hash,code_cipher) VALUES (?,?,?,?)')
      .bind('gcd_' + crypto.randomUUID().replaceAll('-', ''), batchId, await sha256(code), await seal(key, code)));
  }
  for (let start = 0; start < writes.length; start += 100) await env.DB.batch(writes.slice(start, start + 100));
  await audit(env, principal.userUuid, 'gift_codes.create', batchId, body.reason.trim(), { template_id: template.template_id, version: template.version, count: body.count });
  return json({ batch_id: batchId, count: body.count }, 201);
}

async function listBatches(env) {
  const { results } = await env.DB.prepare(`SELECT b.batch_id, b.label, b.template_id, b.template_version, b.code_count, b.expires_at, b.state, b.created_by, b.created_at,
      b.revoked_at, (SELECT name FROM gift_templates t WHERE t.template_id = b.template_id) AS template_name,
      SUM(c.state = 'available') AS available, SUM(c.state = 'redeemed') AS redeemed, SUM(c.state = 'revoked') AS revoked
    FROM gift_code_batches b LEFT JOIN gift_codes c ON c.batch_id = b.batch_id GROUP BY b.batch_id ORDER BY b.created_at DESC LIMIT 200`).bind().all();
  return json({ items: results.map(row => ({ ...row, available: row.available ?? 0, redeemed: row.redeemed ?? 0, revoked: row.revoked ?? 0 })) });
}

async function batchCodes(env, batchId) {
  const batch = await env.DB.prepare(`SELECT b.*, (SELECT name FROM gift_templates t WHERE t.template_id = b.template_id) AS template_name
    FROM gift_code_batches b WHERE batch_id = ?`).bind(batchId).first();
  if (!batch) return null;
  const key = await cipherKey(env);
  const { results } = await env.DB.prepare(`SELECT c.code_id, c.code_cipher, c.state, c.redeemed_by, c.redeemed_at, c.gift_id, c.revoked_at, c.created_at,
      (SELECT state FROM admin_gifts g WHERE g.gift_id = c.gift_id) AS gift_state FROM gift_codes c WHERE batch_id = ? ORDER BY c.created_at, c.code_id`).bind(batchId).all();
  const codes = [];
  for (const { code_cipher: cipher, ...row } of results) {
    const plain = key ? await open(key, cipher) : null;
    codes.push({ ...row, code: plain ? displayCode(plain) : null });
  }
  const { command_key: _key, ...rest } = batch;
  return { ...rest, codes, viewable: Boolean(key) };
}

const csvCell = value => { const text = String(value ?? ''); return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };
const iso = value => value ? new Date(value * 1000).toISOString() : '';

async function revokeCode(env, row, actor, reason) {
  if (row.state === 'available') {
    await env.DB.prepare(`UPDATE gift_codes SET state = 'revoked', revoked_at = unixepoch() WHERE code_id = ? AND state = 'available'`).bind(row.code_id).run();
    return 'disabled';
  }
  if (row.state === 'redeemed' && row.gift_id) {
    const gift = await revokeGift(env, row.gift_id, { actor, reason });
    return gift?.state === 'revoked' ? 'gift_revoked' : 'revoking';
  }
  return row.state;
}

export async function giftCodesAdmin(path, request, env, principal) {
  const match = /^\/v1\/admin\/gift-codes(?:\/(gcb_[a-f0-9]{32})(?:\/(export|revoke)|\/codes\/(gcd_[a-f0-9]{32})\/revoke)?)?$/.exec(path);
  if (!match) return apiError('not_found', 404);
  const [, batchId, action, codeId] = match;
  if (request.method === 'GET') {
    if (!batchId) return listBatches(env);
    const batch = await batchCodes(env, batchId);
    if (!batch) return apiError('gift_code_batch_not_found', 404);
    if (action === 'export') {
      await audit(env, principal.userUuid, 'gift_codes.export', batchId, null, { count: batch.codes.length });
      const lines = [['code', 'status', 'created_at', 'redeemed_at'].join(','),
        ...batch.codes.map(c => [c.code ?? '(not viewable)', c.state, iso(c.created_at), iso(c.redeemed_at)].map(csvCell).join(','))];
      const name = batch.label.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40) || 'gift-codes';
      return new Response(lines.join('\r\n') + '\r\n', { headers: { ...noStore, 'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${name}-${batchId.slice(4, 12)}.csv"` } });
    }
    if (action) return apiError('method_not_allowed', 405);
    return json(batch);
  }
  if (request.method !== 'POST') return apiError('method_not_allowed', 405);
  const body = await readJsonBody(request, 4096);
  if (!batchId) return createBatch(env, principal, body);
  if (action !== 'revoke' && !codeId) return apiError('method_not_allowed', 405);
  if (!validReason(body?.reason)) return apiError('reason_required', 400);
  const reason = body.reason.trim();
  const batch = await env.DB.prepare('SELECT batch_id, state FROM gift_code_batches WHERE batch_id = ?').bind(batchId).first();
  if (!batch) return apiError('gift_code_batch_not_found', 404);
  if (codeId) {
    const row = await env.DB.prepare('SELECT * FROM gift_codes WHERE code_id = ? AND batch_id = ?').bind(codeId, batchId).first();
    if (!row) return apiError('gift_code_not_found', 404);
    const outcome = await revokeCode(env, row, principal.userUuid, reason);
    await audit(env, principal.userUuid, 'gift_code.revoke', codeId, reason, { batch_id: batchId, outcome });
    return json({ code_id: codeId, outcome });
  }
  if (batch.state !== 'revoked') {
    await env.DB.prepare(`UPDATE gift_code_batches SET state = 'revoked', revoked_at = unixepoch(), revoked_by = ?, revoke_reason = ? WHERE batch_id = ? AND state = 'active'`)
      .bind(principal.userUuid, reason, batchId).run();
    await audit(env, principal.userUuid, 'gift_codes.revoke', batchId, reason);
  }
  const { results } = await env.DB.prepare(`SELECT * FROM gift_codes WHERE batch_id = ? AND state IN ('available','redeemed')`).bind(batchId).all();
  const outcomes = { disabled: 0, gift_revoked: 0, revoking: 0 };
  // Unredeemed codes are disabled in one statement; redeemed codes' gifts are revoked one by one.
  const disabled = await env.DB.prepare(`UPDATE gift_codes SET state = 'revoked', revoked_at = unixepoch() WHERE batch_id = ? AND state = 'available'`).bind(batchId).run();
  outcomes.disabled = Number(disabled.meta?.changes ?? 0);
  for (const row of results.filter(item => item.state === 'redeemed')) {
    try {
      const gift = await env.DB.prepare('SELECT state FROM admin_gifts WHERE gift_id = ?').bind(row.gift_id).first();
      if (gift?.state === 'revoked') continue;
      outcomes[await revokeCode(env, row, principal.userUuid, reason)]++;
    } catch { outcomes.revoking++; }
  }
  return json({ batch_id: batchId, ...outcomes });
}

// ---- people ----
async function guessingAllowed(env, userUuid) {
  const row = await env.DB.prepare('SELECT window_start, failures FROM gift_code_attempts WHERE user_uuid = ?').bind(userUuid).first();
  return !row || row.window_start < epoch() - 3600 || row.failures < maxFailuresPerHour;
}
async function recordFailure(env, userUuid) {
  await env.DB.prepare(`INSERT INTO gift_code_attempts (user_uuid, window_start, failures) VALUES (?, ?, 1)
    ON CONFLICT(user_uuid) DO UPDATE SET failures = CASE WHEN window_start < excluded.window_start - 3600 THEN 1 ELSE failures + 1 END,
      window_start = CASE WHEN window_start < excluded.window_start - 3600 THEN excluded.window_start ELSE window_start END`).bind(userUuid, epoch()).run();
}

/** Gives the person the gift of a redeemed code (idempotent per code); used on redemption and by the scheduled retry. */
async function deliverCode(env, code) {
  const template = await templateVersion(env, code.template_id, code.template_version);
  if (!template) throw new Error('gift_template_not_found');
  const normalized = await normalizeComponents(env, resolveExpiry(JSON.parse(template.components_json), code.redeemed_at ?? epoch()), epoch());
  if (normalized.error) throw new Error(normalized.error);
  const created = await createGift(env, { commandKey: 'code:' + code.code_id, targetUuid: code.redeemed_by, operator: 'gift_code',
    reason: 'Gift code: ' + code.label, components: normalized.components, source: 'gift_code',
    meta: { templateId: template.template_id, templateVersion: template.version, originRef: code.code_id } });
  if (created.conflict) throw new Error('idempotency_conflict');
  await env.DB.prepare('UPDATE gift_codes SET gift_id = ? WHERE code_id = ? AND gift_id IS NULL').bind(created.giftId, code.code_id).run();
  return fulfillGift(env, created.giftId);
}

async function redeem(env, userUuid, body) {
  if (!await guessingAllowed(env, userUuid)) return apiError('gift_code_attempts_exceeded', 429);
  const normalized = normalizeCode(body?.code);
  if (!normalized) { await recordFailure(env, userUuid); return apiError('gift_code_invalid', 400); }
  const row = await env.DB.prepare(`SELECT c.*, b.label, b.state AS batch_state, b.expires_at, b.template_id, b.template_version
    FROM gift_codes c JOIN gift_code_batches b ON b.batch_id = c.batch_id WHERE c.code_hash = ?`).bind(await sha256(normalized)).first();
  if (!row) { await recordFailure(env, userUuid); return apiError('gift_code_invalid', 400); }
  if (row.state === 'redeemed') {
    if (row.redeemed_by !== userUuid) return apiError('gift_code_used', 409);
    const gift = row.gift_id ? await env.DB.prepare('SELECT state FROM admin_gifts WHERE gift_id = ?').bind(row.gift_id).first() : null;
    return json({ state: 'already_redeemed', gift_id: row.gift_id, gift_state: gift?.state ?? 'pending', label: row.label });
  }
  if (row.state !== 'available' || row.batch_state !== 'active' || (row.expires_at !== null && row.expires_at <= epoch())) return apiError('gift_code_unavailable', 409);
  const claimed = await env.DB.prepare(`UPDATE gift_codes SET state = 'redeemed', redeemed_by = ?, redeemed_at = unixepoch()
    WHERE code_id = ? AND state = 'available' RETURNING redeemed_at`).bind(userUuid, row.code_id).first();
  if (!claimed) return apiError('gift_code_used', 409);
  let gift = null;
  try { gift = await deliverCode(env, { ...row, redeemed_by: userUuid, redeemed_at: claimed.redeemed_at }); } catch { gift = null; }
  return json({ state: gift?.state === 'fulfilled' ? 'redeemed' : 'being_added', gift_id: gift?.gift_id ?? null, label: row.label,
    components: gift?.components?.map(({ kind, state, app_ids, units, bytes, count, reset_kind, quantity, app_id, meter_code, expires_at }) =>
      ({ kind, state, app_ids, units, bytes, count, reset_kind, quantity, app_id, meter_code, expires_at })) ?? [] }, 201);
}

async function myCodes(env, userUuid) {
  const { results } = await env.DB.prepare(`SELECT c.code_id, c.redeemed_at, c.gift_id, b.label, g.state AS gift_state, g.revoked_at,
      (SELECT json_group_array(json_object('kind', kind, 'state', state, 'payload', json(payload_json))) FROM admin_gift_components gc WHERE gc.gift_id = c.gift_id) AS parts
    FROM gift_codes c JOIN gift_code_batches b ON b.batch_id = c.batch_id LEFT JOIN admin_gifts g ON g.gift_id = c.gift_id
    WHERE c.redeemed_by = ? ORDER BY c.redeemed_at DESC LIMIT 100`).bind(userUuid).all();
  return json({ items: results.map(row => ({ code_id: row.code_id, label: row.label, redeemed_at: row.redeemed_at, state: row.gift_state ?? 'pending', revoked_at: row.revoked_at,
    components: JSON.parse(row.parts ?? '[]').map(part => ({ kind: part.kind, state: part.state, ...part.payload })) })) });
}

export async function giftCodeRoute(path, request, env, ingress) {
  if (path !== '/v1/me/gift-codes' && path !== '/v1/me/gift-codes/redeem') return null;
  const redeeming = path.endsWith('/redeem');
  if (request.method !== (redeeming ? 'POST' : 'GET')) return apiError('method_not_allowed', 405);
  if (redeeming && !validWriteOrigin(request, ingress)) return apiError('invalid_origin', 403);
  const principal = await accountPrincipal(request, env, ingress);
  if (principal instanceof Response) return principal;
  if (principal.userUuid === 'admin') return apiError('personal_account_required', 403);
  try {
    return redeeming ? await redeem(env, principal.userUuid, await readJsonBody(request, 1024)) : await myCodes(env, principal.userUuid);
  } catch { return apiError('gift_codes_unavailable', 503); }
}

/** Scheduled: delivers gifts for codes that were redeemed but not yet given (for example after a failure). */
export async function retryCodeDeliveries(env, limit = 20) {
  const { results } = await env.DB.prepare(`SELECT c.*, b.label, b.template_id, b.template_version FROM gift_codes c JOIN gift_code_batches b ON b.batch_id = c.batch_id
    WHERE c.state = 'redeemed' AND c.gift_id IS NULL AND c.redeemed_at < unixepoch() - 60 LIMIT ?`).bind(limit).all();
  for (const row of results) { try { await deliverCode(env, row); } catch { /* Next run. */ } }
}
