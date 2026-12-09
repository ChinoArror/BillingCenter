// Revoking a gift: reclaims what is still unused and leaves what was used.
//   Lifetime Apps   access granted by this gift ends (access from a purchase or another gift is unaffected)
//   AI credits      what is left of the gift's credit lot is forfeited; credits held by a request in progress are
//                   forfeited when it settles
//   Storage         the gift's capacity grant ends (files are not deleted)
//   Reset cards     unused cards are cancelled; used cards stay used
//   Meter units     the grant's units are reclaimed, at most what the person has left unused on that meter
//   Reset usage now already applied; cannot be undone
// Components not delivered yet are cancelled (retries stop). Revocation runs component by component in order, is
// idempotent, and resumes after a failure (the scheduled run retries gifts left in 'revoking').
import { userQuotaCall } from './quota/user-quota.mjs';
import { projectQuota, trackQuotaSubject } from './quota/project.mjs';
import { storageLimit } from './storage-control.mjs';
import { readGift } from './gifts.mjs';

const epoch = () => Math.floor(Date.now() / 1000);

async function quota(env, userUuid, route, body) {
  const response = await userQuotaCall(env, userUuid, route, body);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(data.code || 'quota_operation_failed'); error.code = data.code || 'quota_operation_failed'; throw error; }
  return data;
}

async function meterIncluded(env, appId, meterCode) {
  const row = await env.DB.prepare('SELECT included_quantity FROM resource_meters WHERE app_id = ? AND meter_code = ?').bind(appId, meterCode).first();
  return row?.included_quantity ?? 0;
}

/** What revoking one delivered component would do now (preview) or does (apply). */
async function reclaim(env, gift, row, apply) {
  const component = JSON.parse(row.payload_json);
  const key = `${gift.gift_id}:${row.ordinal}`;
  const user = gift.target_uuid;
  const now = epoch();
  switch (component.kind) {
    case 'lifetime_apps': {
      const { results } = await env.DB.prepare(`SELECT app_id FROM app_entitlements WHERE user_uuid = ? AND source = ? AND source_event_id = ? AND revoked_at IS NULL`)
        .bind(user, gift.source, gift.gift_id).all();
      const apps = [];
      for (const { app_id: appId } of results) {
        const other = await env.DB.prepare(`SELECT 1 AS found FROM app_entitlements WHERE user_uuid = ? AND app_id = ? AND revoked_at IS NULL
          AND (valid_until IS NULL OR valid_until > ?) AND NOT (source = ? AND source_event_id = ?) LIMIT 1`).bind(user, appId, now, gift.source, gift.gift_id).first();
        apps.push({ app_id: appId, keeps_access: Boolean(other) });
      }
      if (apply && apps.length) await env.DB.prepare(`UPDATE app_entitlements SET revoked_at = ? WHERE user_uuid = ? AND source = ? AND source_event_id = ? AND revoked_at IS NULL`)
        .bind(now, user, gift.source, gift.gift_id).run();
      return { apps };
    }
    case 'credits': {
      const result = await quota(env, user, 'credits-revoke', { id: 'gift:' + key, preview: !apply });
      return { granted: result.granted ?? component.units, used: result.used ?? 0, in_use: result.in_use ?? 0, reclaimed: result.reclaimed ?? 0, expired: Boolean(result.expired) };
    }
    case 'storage': {
      const grant = await env.DB.prepare('SELECT bytes, expires_at, revoked_at FROM storage_capacity_grants WHERE grant_id = ?').bind('gift:' + key).first();
      const live = grant && grant.revoked_at === null && (grant.expires_at === null || grant.expires_at > now);
      const limitBefore = await storageLimit(env, user);
      let used = null;
      try { used = (await quota(env, user, 'snapshot', { storage_limit_bytes: limitBefore })).storage?.used_bytes ?? null; } catch { used = null; }
      const view = { bytes: grant?.bytes ?? component.bytes, ended: Boolean(live), limit_before: limitBefore, limit_after: live ? limitBefore - grant.bytes : limitBefore, used_bytes: used };
      if (apply && live) await env.DB.prepare('UPDATE storage_capacity_grants SET revoked_at = ? WHERE grant_id = ? AND revoked_at IS NULL').bind(now, 'gift:' + key).run();
      return { ...view, over_limit: used !== null && used > view.limit_after };
    }
    case 'reset_cards': {
      const ids = Array.from({ length: component.count }, (_, index) => `gift:${key}:${index}`);
      const cards = (await quota(env, user, 'reset-list', {})).items?.filter(card => ids.includes(card.id ?? card.card_id)) ?? [];
      const available = cards.filter(card => card.state === 'available');
      if (apply) for (const card of available) await quota(env, user, 'reset-revoke', { id: card.id ?? card.card_id });
      return { cancelled: available.length, used: cards.filter(card => card.state === 'redeemed').length, count: component.count };
    }
    case 'meter': {
      const included = await meterIncluded(env, component.app_id, component.meter_code);
      const result = await quota(env, user, 'meter-revoke', { id: 'gift:' + key, included, preview: !apply });
      return { granted: result.granted ?? component.quantity, reclaimed: result.reclaimed ?? 0, kept: (result.granted ?? component.quantity) - (result.reclaimed ?? 0), expired: Boolean(result.expired) };
    }
    case 'immediate_reset':
      return { cannot_undo: true };
    default:
      throw new Error('Unknown gift component');
  }
}

/** Preview: for every component, what revoking does now. */
export async function previewRevocation(env, giftId) {
  const gift = await env.DB.prepare('SELECT * FROM admin_gifts WHERE gift_id = ?').bind(giftId).first();
  if (!gift) return null;
  const { results } = await env.DB.prepare('SELECT * FROM admin_gift_components WHERE gift_id = ? ORDER BY ordinal').bind(giftId).all();
  const components = [];
  for (const row of results) {
    const base = { ordinal: row.ordinal, kind: row.kind, ...JSON.parse(row.payload_json) };
    if (row.state === 'revoked' || row.state === 'cancelled') components.push({ ...base, action: 'done', reclaimed: row.reclaimed_json ? JSON.parse(row.reclaimed_json) : null });
    else if (row.state === 'pending' || row.state === 'failed') components.push({ ...base, action: 'cancel' });
    else if (row.state === 'no_op') components.push({ ...base, action: 'nothing' });
    else components.push({ ...base, action: row.kind === 'immediate_reset' ? 'keep' : 'reclaim', effect: await reclaim(env, gift, row, false) });
  }
  return { gift_id: gift.gift_id, target_uuid: gift.target_uuid, state: gift.state, components };
}

// In-app only (owner decision): category 'system' is not copied to email; 'billing' notices always are.
async function notify(env, gift, components) {
  const parts = components.filter(item => item.state === 'revoked' && item.kind !== 'immediate_reset').map(item => item.kind);
  const labels = { lifetime_apps: 'App access', credits: 'unused AI credits', storage: 'extra storage', reset_cards: 'unused reset cards', meter: 'unused meter units' };
  const body = parts.length ? `An administrator withdrew a gift: ${[...new Set(parts)].map(kind => labels[kind]).join(', ')}. What you already used is not affected.`
    : 'An administrator withdrew a gift. What you already used is not affected.';
  await env.DB.prepare(`INSERT INTO billing_notifications (notification_id,user_uuid,category,title,body,source_event_id,important,created_at)
    VALUES (?,?,?,?,?,?,1,?) ON CONFLICT(user_uuid,category,source_event_id) DO NOTHING`)
    .bind(crypto.randomUUID(), gift.target_uuid, 'system', 'A gift was withdrawn', body, 'gift-revoked:' + gift.gift_id, epoch()).run().catch(() => {});
}

/**
 * Revokes a gift. The first revoker's identity and reason are kept; calling again (or the scheduled retry) continues an
 * unfinished revocation. Returns the gift as readGift reports it, or null when it does not exist.
 */
export async function revokeGift(env, giftId, { actor, reason }) {
  const gift = await env.DB.prepare('SELECT * FROM admin_gifts WHERE gift_id = ?').bind(giftId).first();
  if (!gift) return null;
  if (gift.state === 'revoked') return { ...(await readGift(env, giftId)), duplicate: true };
  if (gift.state !== 'revoking') {
    await env.DB.prepare(`UPDATE admin_gifts SET state = 'revoking', revoked_by = ?, revoke_reason = ?, revoked_at = ?, updated_at = unixepoch()
      WHERE gift_id = ? AND state NOT IN ('revoking','revoked')`).bind(actor, reason, epoch(), giftId).run();
    await env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), actor, 'gift.revoke', gift.target_uuid, giftId, reason, JSON.stringify({ source: gift.source, origin_ref: gift.origin_ref ?? null })).run();
  }
  const current = { ...gift, state: 'revoking' };
  await trackQuotaSubject(env, gift.target_uuid).catch(() => {});
  const { results } = await env.DB.prepare('SELECT * FROM admin_gift_components WHERE gift_id = ? ORDER BY ordinal').bind(giftId).all();
  let failed = false;
  for (const row of results) {
    if (row.state === 'revoked' || row.state === 'cancelled') continue;
    try {
      if (row.state === 'pending' || row.state === 'failed') {
        await env.DB.prepare(`UPDATE admin_gift_components SET state = 'cancelled', revoked_at = unixepoch() WHERE gift_id = ? AND ordinal = ? AND state IN ('pending','failed')`)
          .bind(giftId, row.ordinal).run();
        continue;
      }
      const effect = row.state === 'no_op' ? { nothing: true } : await reclaim(env, current, row, true);
      await env.DB.prepare(`UPDATE admin_gift_components SET state = 'revoked', reclaimed_json = ?, revoked_at = unixepoch(), last_error = NULL
        WHERE gift_id = ? AND ordinal = ?`).bind(JSON.stringify(effect), giftId, row.ordinal).run();
    } catch (error) {
      failed = true;
      await env.DB.prepare('UPDATE admin_gift_components SET last_error = ?, attempts = attempts + 1 WHERE gift_id = ? AND ordinal = ?')
        .bind('revoke:' + String(error?.code || 'failed').slice(0, 70), giftId, row.ordinal).run();
      break;
    }
  }
  if (!failed) {
    await env.DB.prepare(`UPDATE admin_gifts SET state = 'revoked', updated_at = unixepoch() WHERE gift_id = ? AND state = 'revoking'`).bind(giftId).run();
    try { await projectQuota(env, gift.target_uuid); } catch { /* The scheduled projection catches up. */ }
    const { results: done } = await env.DB.prepare('SELECT kind, state FROM admin_gift_components WHERE gift_id = ?').bind(giftId).all();
    await notify(env, gift, done);
  } else {
    await env.DB.prepare('UPDATE admin_gifts SET updated_at = unixepoch() WHERE gift_id = ?').bind(giftId).run();
  }
  return { ...(await readGift(env, giftId)), duplicate: false };
}

/** Scheduled: continues revocations that stopped part-way. */
export async function retryRevocations(env, limit = 10) {
  const { results } = await env.DB.prepare(`SELECT gift_id, revoked_by, revoke_reason FROM admin_gifts WHERE state = 'revoking'
    AND updated_at < unixepoch() - 60 ORDER BY updated_at LIMIT ?`).bind(limit).all();
  for (const row of results) {
    try { await revokeGift(env, row.gift_id, { actor: row.revoked_by, reason: row.revoke_reason }); } catch { /* Next run. */ }
  }
}
