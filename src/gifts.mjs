// Composite gift fulfillment engine (V2.4 §4.2). Administrator gifts, reset-card issuing and
// direct resets all become gift commands with ordered components. D1 records the command first;
// every component is applied with a stable idempotency key, so a retry only re-runs incomplete
// components and never duplicates entitlements, credit lots, storage grants or cards.
import { userQuotaCall } from './quota/user-quota.mjs';
import { projectQuota, trackQuotaSubject } from './quota/project.mjs';

const resetKinds = ['session','weekly','full','forgiveness'];
const appPattern = /^[A-Za-z0-9_-]{1,96}$/;
const meterPattern = /^[a-z][a-z0-9_-]{0,63}$/;
const MAX_UNITS = 1_000_000_000_000;
const kindOrder = { lifetime_apps: 0, meter: 1, credits: 2, storage: 3, reset_cards: 4, immediate_reset: 5 };

const positive = (value, max = MAX_UNITS) => Number.isSafeInteger(value) && value > 0 && value <= max;
const futureOrNull = (value, now) => value === null || value === undefined || (Number.isSafeInteger(value) && value > now && value < 8_000_000_000);

async function sha256(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// Validates and normalizes components. Returns {components} or {error}.
export async function normalizeComponents(env, input, now) {
  if (!Array.isArray(input) || !input.length || input.length > 12) return { error: 'invalid_gift_components' };
  const components = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') return { error: 'invalid_gift_component' };
    const expires = raw.expires_at ?? null;
    if (!futureOrNull(expires, now)) return { error: 'invalid_gift_expiry' };
    switch (raw.kind) {
      case 'lifetime_apps': {
        const ids = [...new Set(Array.isArray(raw.app_ids) ? raw.app_ids : [])];
        if (!ids.length || ids.length > 100 || !ids.every(id => typeof id === 'string' && appPattern.test(id))) return { error: 'invalid_gift_apps' };
        const placeholders = ids.map(() => '?').join(',');
        const { results } = await env.DB.prepare(`SELECT app_id FROM registered_apps WHERE app_id IN (${placeholders})
          AND access_model='lifetime' AND status='active' AND app_id <> 'billing'`).bind(...ids).all();
        if (results.length !== ids.length) return { error: 'gift_app_not_lifetime' };
        components.push({ kind: 'lifetime_apps', app_ids: ids.sort() });
        break;
      }
      case 'credits':
        if (!positive(raw.units)) return { error: 'invalid_gift_credits' };
        components.push({ kind: 'credits', units: raw.units, expires_at: expires });
        break;
      case 'storage':
        if (!positive(raw.bytes, Number.MAX_SAFE_INTEGER)) return { error: 'invalid_gift_storage' };
        components.push({ kind: 'storage', bytes: raw.bytes, expires_at: expires });
        break;
      case 'reset_cards':
        if (!resetKinds.includes(raw.reset_kind) || !Number.isSafeInteger(raw.count) || raw.count < 1 || raw.count > 50) return { error: 'invalid_gift_reset_cards' };
        components.push({ kind: 'reset_cards', reset_kind: raw.reset_kind, count: raw.count, expires_at: expires });
        break;
      case 'immediate_reset':
        if (!resetKinds.includes(raw.reset_kind)) return { error: 'invalid_gift_reset' };
        components.push({ kind: 'immediate_reset', reset_kind: raw.reset_kind });
        break;
      case 'meter': {
        if (typeof raw.app_id !== 'string' || typeof raw.meter_code !== 'string' || !positive(raw.quantity)) return { error: 'invalid_gift_meter' };
        const meter = await env.DB.prepare("SELECT state FROM resource_meters WHERE app_id=? AND meter_code=?").bind(raw.app_id, raw.meter_code).first();
        if (meter?.state !== 'active') return { error: 'gift_meter_not_active' };
        components.push({ kind: 'meter', app_id: raw.app_id, meter_code: raw.meter_code, quantity: raw.quantity, expires_at: expires });
        break;
      }
      default:
        return { error: 'invalid_gift_component' };
    }
  }
  // Entitlements are applied before resets so a combined plan + reset acts on the new allowance.
  components.sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind]);
  return { components };
}

export async function createGift(env, { commandKey, targetUuid, operator, reason, components, source = 'admin_gift', meta = {} }) {
  const fingerprint = await sha256(JSON.stringify([targetUuid, components, source]));
  const existing = await env.DB.prepare('SELECT gift_id, fingerprint FROM admin_gifts WHERE command_key=?').bind(commandKey).first();
  if (existing) return existing.fingerprint === fingerprint ? { giftId: existing.gift_id, duplicate: true } : { conflict: true };
  const giftId = 'gift_' + crypto.randomUUID().replaceAll('-', '');
  const writes = [
    env.DB.prepare(`INSERT INTO admin_gifts (gift_id,command_key,target_uuid,operator,reason,source,state,fingerprint,template_id,template_version,send_id)
      VALUES (?,?,?,?,?,?,'pending',?,?,?,?)`).bind(giftId, commandKey, targetUuid, operator, reason, source, fingerprint,
      meta.templateId ?? null, meta.templateVersion ?? null, meta.sendId ?? null),
    env.DB.prepare('UPDATE admin_gifts SET origin_ref = ? WHERE gift_id = ?').bind(meta.originRef ?? null, giftId),
    ...components.map((component, ordinal) => env.DB.prepare(`INSERT INTO admin_gift_components (gift_id,ordinal,kind,payload_json,state)
      VALUES (?,?,?,?,'pending')`).bind(giftId, ordinal, component.kind, JSON.stringify(component))),
    env.DB.prepare(`INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)`)
      .bind(crypto.randomUUID(), operator, { admin_gift: 'gift.create', gift_code: 'gift.code', gift_rule: 'gift.rule', gift_product: 'gift.product' }[source] ?? 'gift.registration', targetUuid, giftId, reason,
        JSON.stringify({ components: components.map(item => item.kind) })),
  ];
  try { await env.DB.batch(writes); }
  catch (error) {
    const raced = await env.DB.prepare('SELECT gift_id, fingerprint FROM admin_gifts WHERE command_key=?').bind(commandKey).first();
    if (raced) return raced.fingerprint === fingerprint ? { giftId: raced.gift_id, duplicate: true } : { conflict: true };
    throw error;
  }
  return { giftId, duplicate: false };
}

async function quota(env, userUuid, route, body) {
  const response = await userQuotaCall(env, userUuid, route, body);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.code || 'quota_operation_failed');
    error.code = data.code || 'quota_operation_failed';
    error.status = response.status;
    throw error;
  }
  return data;
}

async function applyComponent(env, gift, ordinal, component) {
  const key = `${gift.gift_id}:${ordinal}`;
  const user = gift.target_uuid;
  switch (component.kind) {
    case 'lifetime_apps': {
      let inserted = 0;
      for (const appId of component.app_ids) {
        const existing = await env.DB.prepare(`SELECT 1 AS present FROM app_entitlements WHERE user_uuid=? AND app_id=? AND revoked_at IS NULL
          AND permanent=1 AND NOT (source=? AND source_event_id=?)`).bind(user, appId, gift.source, gift.gift_id).first();
        if (existing) continue; // Already owned: auditable no-op, no duplicate balance.
        const result = await env.DB.prepare(`INSERT INTO app_entitlements (entitlement_id,user_uuid,app_id,source,source_event_id,permanent)
          VALUES (?,?,?,?,?,1) ON CONFLICT(user_uuid,app_id,source,source_event_id) DO NOTHING`)
          .bind('ent_' + crypto.randomUUID().replaceAll('-', ''), user, appId, gift.source, gift.gift_id).run();
        inserted += Number(result.meta?.changes || 0);
      }
      const owned = await env.DB.prepare(`SELECT count(*) AS count FROM app_entitlements WHERE user_uuid=? AND source=? AND source_event_id=?`)
        .bind(user, gift.source, gift.gift_id).first();
      return owned.count === 0 ? 'no_op' : 'applied';
    }
    case 'credits':
      await trackQuotaSubject(env, user);
      await quota(env, user, 'credits', { id: 'gift:' + key, units: component.units, expires_at: component.expires_at ?? null });
      return 'applied';
    case 'storage':
      await env.DB.prepare(`INSERT INTO storage_capacity_grants (grant_id,user_uuid,bytes,expires_at) VALUES (?,?,?,?)
        ON CONFLICT(grant_id) DO NOTHING`).bind('gift:' + key, user, component.bytes, component.expires_at ?? null).run();
      return 'applied';
    case 'reset_cards':
      await trackQuotaSubject(env, user);
      for (let index = 0; index < component.count; index++) {
        await quota(env, user, 'reset-issue', { id: `gift:${key}:${index}`, kind: component.reset_kind,
          source: gift.source, expires_at: component.expires_at ?? null });
      }
      return 'applied';
    case 'immediate_reset': {
      await trackQuotaSubject(env, user);
      const result = await quota(env, user, 'reset-direct', { operation_id: 'gift:' + key, kind: component.reset_kind, operator: gift.operator });
      return result.state === 'no_op' ? 'no_op' : 'applied';
    }
    case 'meter':
      await trackQuotaSubject(env, user);
      await quota(env, user, 'meter-grant', { id: 'gift:' + key, app: component.app_id, meter: component.meter_code,
        quantity: component.quantity, expires_at: component.expires_at ?? null });
      return 'applied';
    default:
      throw new Error('Unknown gift component');
  }
}

// Applies pending/failed components in order. Stops at the first failure so later components
// (for example a reset after a plan grant) never run ahead of an earlier one.
export async function fulfillGift(env, giftId) {
  const gift = await env.DB.prepare('SELECT * FROM admin_gifts WHERE gift_id=?').bind(giftId).first();
  if (!gift) return null;
  // A revoked (or revoking) gift is never delivered further.
  if (gift.state === 'revoking' || gift.state === 'revoked') return readGift(env, giftId);
  const { results } = await env.DB.prepare(`SELECT * FROM admin_gift_components WHERE gift_id=? ORDER BY ordinal`).bind(giftId).all();
  let failed = false;
  for (const row of results) {
    if (row.state === 'applied' || row.state === 'no_op') continue;
    if (failed) break;
    try {
      const outcome = await applyComponent(env, gift, row.ordinal, JSON.parse(row.payload_json));
      await env.DB.prepare(`UPDATE admin_gift_components SET state=?, attempts=attempts+1, last_error=NULL, applied_at=unixepoch()
        WHERE gift_id=? AND ordinal=? AND state IN ('pending','failed')`).bind(outcome, giftId, row.ordinal).run();
    } catch (error) {
      failed = true;
      await env.DB.prepare(`UPDATE admin_gift_components SET state='failed', attempts=attempts+1, last_error=? WHERE gift_id=? AND ordinal=?`)
        .bind(String(error?.code || 'component_failed').slice(0, 80), giftId, row.ordinal).run();
    }
  }
  const state = failed ? 'partial_failure' : 'fulfilled';
  await env.DB.prepare(`UPDATE admin_gifts SET state=?, updated_at=unixepoch() WHERE gift_id=? AND state IN ('pending','partial_failure','fulfilled')`).bind(state, giftId).run();
  if (!failed) {
    try { await projectQuota(env, gift.target_uuid); } catch { /* Cron reconciliation retries the projection. */ }
  }
  return readGift(env, giftId);
}

export async function readGift(env, giftId) {
  const gift = await env.DB.prepare(`SELECT gift_id,target_uuid,operator,reason,source,state,created_at,updated_at,template_id,template_version,send_id,
    origin_ref,revoked_at,revoked_by,revoke_reason,(SELECT name FROM gift_templates t WHERE t.template_id=admin_gifts.template_id) AS template_name FROM admin_gifts WHERE gift_id=?`)
    .bind(giftId).first();
  if (!gift) return null;
  const { results } = await env.DB.prepare(`SELECT ordinal,kind,payload_json,state,attempts,last_error,applied_at,reclaimed_json,revoked_at FROM admin_gift_components
    WHERE gift_id=? ORDER BY ordinal`).bind(giftId).all();
  return { ...gift, components: results.map(({ payload_json: payload, reclaimed_json: reclaimed, ...row }) => ({ ...row, ...JSON.parse(payload), reclaimed: reclaimed ? JSON.parse(reclaimed) : null })) };
}

export async function retryPendingGifts(env, limit = 10) {
  const { results } = await env.DB.prepare(`SELECT gift_id FROM admin_gifts WHERE state IN ('pending','partial_failure')
    AND updated_at < unixepoch() - 60 ORDER BY updated_at LIMIT ?`).bind(limit).all();
  for (const row of results) {
    try { await fulfillGift(env, row.gift_id); } catch { /* Left for the next scan. */ }
  }
}
