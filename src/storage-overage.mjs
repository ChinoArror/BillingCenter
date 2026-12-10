// Storage over the limit (plan Phase 5). Stored data is counted from the allocation projection; capacity from active
// grants (storage plans, packs, gifts, the Owner allowance). When data is above capacity:
//   day 0     the person is told by email and in Billing (red notice in their panel and in the admin panel); uploads
//             already pause at the limit, downloads and deletions keep working
//   reminders 7 days and 1 day before the deadline (email and in Billing)
//   deadline  (30 days by default; an administrator can extend it per person) Billing re-checks the balance, then asks
//             the Apps to delete chosen files, in the order the owner set (newest, oldest or largest first), until the
//             account is back under the limit. Each App lists them (GET /v1/storage/removals), deletes the files and
//             releases the allocation as usual. Removal stays off until the owner chooses the order.
// Getting back under the limit at any point (deleting files, buying storage) ends it and cancels open requests.
import { apiError, noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';

const DAY = 86400;
const epoch = () => Math.floor(Date.now() / 1000);
const json = (value, status = 200) => Response.json(value, { status, headers: noStore });
const validReason = value => typeof value === 'string' && value.trim().length >= 3 && value.length <= 300;
const gib = bytes => (bytes / 1024 ** 3).toFixed(bytes >= 10 * 1024 ** 3 ? 0 : 2) + ' GB';
const dateText = at => new Date(at * 1000).toISOString().slice(0, 10);
const orders = { newest: 'observed_at DESC, object_id', oldest: 'observed_at ASC, object_id', largest: 'bytes DESC, observed_at DESC, object_id' };

async function settings(env) {
  return env.DB.prepare('SELECT deletion_order, grace_days, updated_by, updated_at FROM storage_overage_settings WHERE singleton = 1').first();
}

/** Stored bytes and capacity for one person. */
export async function storageBalance(env, userUuid, now = epoch()) {
  const row = await env.DB.prepare(`SELECT
      (SELECT COALESCE(SUM(bytes),0) FROM storage_allocation_projection WHERE user_uuid = ?) AS used,
      (SELECT COALESCE(SUM(bytes),0) FROM storage_capacity_grants WHERE user_uuid = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)) AS cap`)
    .bind(userUuid, userUuid, now).first();
  return { used: row?.used ?? 0, limit: row?.cap ?? 0 };
}

function notice(env, userUuid, key, title, body, category = 'billing') {
  // 'billing' notices are always emailed as well as shown in Billing.
  return env.DB.prepare(`INSERT INTO billing_notifications (notification_id,user_uuid,category,title,body,important,source_event_id,created_at)
    VALUES (?,?,?,?,?,1,?,unixepoch()) ON CONFLICT(user_uuid,category,source_event_id) DO NOTHING`)
    .bind(crypto.randomUUID(), userUuid, category, title, body, key).run();
}

const advice = 'Delete files you no longer need in your Apps, or add storage in the Billing store.';

/** Scheduled: start, remind, resolve and (after the deadline) remove. */
export async function processStorageOverages(env, now = epoch()) {
  const db = env.DB;
  const config = await settings(env).catch(() => null);
  if (!config) return;
  // 1. People newly over their limit.
  const { results: over } = await db.prepare(`SELECT p.user_uuid, p.used, COALESCE(g.cap, 0) AS cap FROM
      (SELECT user_uuid, SUM(bytes) AS used FROM storage_allocation_projection GROUP BY user_uuid) p
      LEFT JOIN (SELECT user_uuid, SUM(bytes) AS cap FROM storage_capacity_grants WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
        GROUP BY user_uuid) g ON g.user_uuid = p.user_uuid
    WHERE p.used > COALESCE(g.cap, 0) LIMIT 200`).bind(now).all();
  for (const row of over) {
    const existing = await db.prepare('SELECT state FROM storage_overages WHERE user_uuid = ?').bind(row.user_uuid).first();
    if (existing && existing.state !== 'resolved') continue;
    const deadline = now + config.grace_days * DAY;
    await db.prepare(`INSERT INTO storage_overages (user_uuid,state,started_at,deadline_at,used_bytes,limit_bytes,notices_sent,updated_at)
      VALUES (?, 'over', ?, ?, ?, ?, 1, ?) ON CONFLICT(user_uuid) DO UPDATE SET state='over', started_at=excluded.started_at, deadline_at=excluded.deadline_at,
        used_bytes=excluded.used_bytes, limit_bytes=excluded.limit_bytes, notices_sent=1, extended_by=NULL, extend_reason=NULL, resolved_at=NULL, updated_at=excluded.updated_at`)
      .bind(row.user_uuid, now, deadline, row.used, row.cap, now).run();
    await notice(env, row.user_uuid, `storage-over:${now}`, 'Your storage is over its limit',
      `You are using ${gib(row.used)} of ${gib(row.cap)}. Uploads are paused; your files can still be opened and deleted. `
      + `If you are still over the limit on ${dateText(deadline)}, files above the limit will be removed. ${advice}`);
  }
  // 2. Everyone being tracked: back under the limit, reminders, deadline.
  const { results: tracked } = await db.prepare(`SELECT * FROM storage_overages WHERE state IN ('over','removing') LIMIT 500`).bind().all();
  for (const item of tracked) {
    const { used, limit } = await storageBalance(env, item.user_uuid, now);
    if (used <= limit) {
      await db.batch([
        db.prepare(`UPDATE storage_overages SET state='resolved', resolved_at=?, used_bytes=?, limit_bytes=?, updated_at=? WHERE user_uuid=?`).bind(now, used, limit, now, item.user_uuid),
        db.prepare(`UPDATE storage_removal_requests SET state='cancelled', done_at=? WHERE user_uuid=? AND state='requested'`).bind(now, item.user_uuid),
      ]);
      await notice(env, item.user_uuid, `storage-resolved:${item.started_at}`, 'Your storage is back under its limit',
        'Uploads work again. Nothing more will be removed.', 'storage');
      continue;
    }
    await db.prepare('UPDATE storage_overages SET used_bytes=?, limit_bytes=?, updated_at=? WHERE user_uuid=?').bind(used, limit, now, item.user_uuid).run();
    const left = item.deadline_at - now;
    if (item.state === 'over' && left > 0) {
      const stage = left <= DAY ? 3 : left <= 7 * DAY ? 2 : 1;
      if (stage > item.notices_sent) {
        await db.prepare('UPDATE storage_overages SET notices_sent=? WHERE user_uuid=?').bind(stage, item.user_uuid).run();
        await notice(env, item.user_uuid, `storage-reminder:${item.started_at}:${item.deadline_at}:${stage}`,
          stage === 3 ? 'Files above your storage limit will be removed tomorrow' : 'Files above your storage limit will be removed in a week',
          `You are using ${gib(used)} of ${gib(limit)}. On ${dateText(item.deadline_at)} files above the limit will be removed. ${advice}`);
      }
      continue;
    }
    // 3. Removal requests already out: mark the ones the Apps have released.
    await db.prepare(`UPDATE storage_removal_requests SET state='done', done_at=? WHERE user_uuid=? AND state='requested' AND EXISTS (
        SELECT 1 FROM storage_allocation_projection p WHERE p.user_uuid=storage_removal_requests.user_uuid AND p.app_id=storage_removal_requests.app_id
          AND p.object_id=storage_removal_requests.object_id AND (p.generation > storage_removal_requests.generation OR p.bytes = 0))`).bind(now, item.user_uuid).run();
    if (item.state === 'removing') {
      const open = await db.prepare(`SELECT COUNT(*) AS n FROM storage_removal_requests WHERE user_uuid=? AND state='requested'`).bind(item.user_uuid).first();
      if (open.n === 0) await db.prepare(`UPDATE storage_overages SET state='over' WHERE user_uuid=?`).bind(item.user_uuid).run(); // still over: choose more next run
      continue;
    }
    // 4. Deadline passed: choose files above the limit (re-checked just now), in the owner's order.
    if (!config.deletion_order) continue;
    const { results: files } = await db.prepare(`SELECT app_id, object_id, generation, bytes FROM storage_allocation_projection
      WHERE user_uuid=? AND bytes > 0 AND NOT EXISTS (SELECT 1 FROM storage_removal_requests r WHERE r.user_uuid=storage_allocation_projection.user_uuid
        AND r.app_id=storage_allocation_projection.app_id AND r.object_id=storage_allocation_projection.object_id AND r.generation=storage_allocation_projection.generation)
      ORDER BY ${orders[config.deletion_order]} LIMIT 500`).bind(item.user_uuid).all();
    const chosen = [];
    let freed = 0;
    for (const file of files) {
      if (used - freed <= limit) break;
      chosen.push(file); freed += file.bytes;
    }
    if (!chosen.length) continue;
    await db.batch([
      ...chosen.map(file => db.prepare(`INSERT INTO storage_removal_requests (user_uuid,app_id,object_id,generation,bytes,state,requested_at)
        VALUES (?,?,?,?,?, 'requested', ?) ON CONFLICT DO NOTHING`).bind(item.user_uuid, file.app_id, file.object_id, file.generation, file.bytes, now)),
      db.prepare(`UPDATE storage_overages SET state='removing', updated_at=? WHERE user_uuid=?`).bind(now, item.user_uuid),
    ]);
    await notice(env, item.user_uuid, `storage-removal:${item.started_at}:${now}`, 'Files above your storage limit are being removed',
      `${chosen.length} file${chosen.length === 1 ? '' : 's'} (${gib(freed)}) above your limit will be deleted by the Apps that store them. Uploads work again once you are under the limit.`);
  }
}

/** For the person's panel: the over-limit state, if any. */
export async function storageStatus(env, userUuid) {
  const row = await env.DB.prepare(`SELECT o.*, (SELECT COUNT(*) FROM storage_removal_requests r WHERE r.user_uuid=o.user_uuid AND r.state='requested') AS removals
    FROM storage_overages o WHERE o.user_uuid = ? AND o.state IN ('over','removing')`).bind(userUuid).first().catch(() => null);
  if (!row) return { over: false };
  return { over: true, state: row.state, deadline_at: row.deadline_at, used_bytes: row.used_bytes, limit_bytes: row.limit_bytes,
    over_bytes: Math.max(0, row.used_bytes - row.limit_bytes), removals_requested: row.removals, started_at: row.started_at };
}

/** For an App (with the person's token): files Billing asked it to delete for this person. */
export async function removalsForApp(env, userUuid, appId) {
  const { results } = await env.DB.prepare(`SELECT object_id, generation, bytes, requested_at FROM storage_removal_requests
    WHERE user_uuid=? AND app_id=? AND state='requested' ORDER BY requested_at, object_id LIMIT 500`).bind(userUuid, appId).all();
  return { items: results, reason: results.length ? 'storage_over_limit' : null };
}

// ---- administration ----
async function audit(env, actor, action, target, reason, detail) {
  await env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), actor, action, null, target, reason ?? null, detail ? JSON.stringify(detail) : null).run();
}

async function listOverages(env) {
  const { results } = await env.DB.prepare(`SELECT o.*, (SELECT COUNT(*) FROM storage_removal_requests r WHERE r.user_uuid=o.user_uuid AND r.state='requested') AS removals
    FROM storage_overages o WHERE o.state IN ('over','removing') OR (o.state='resolved' AND o.resolved_at > unixepoch() - 30*86400)
    ORDER BY CASE o.state WHEN 'removing' THEN 0 WHEN 'over' THEN 1 ELSE 2 END, o.deadline_at LIMIT 300`).bind().all();
  return json({ items: results, settings: await settings(env) });
}

export async function storageOverageAdmin(path, request, env, principal) {
  if (request.method === 'GET' && path === '/v1/admin/storage-overages') return listOverages(env);
  if (request.method !== 'POST') return apiError('method_not_allowed', 405);
  const body = await readJsonBody(request, 2048);
  if (!validReason(body?.reason)) return apiError('reason_required', 400);
  if (path === '/v1/admin/storage-overages/settings') {
    const order = body.deletion_order ?? null;
    if (order !== null && !orders[order]) return apiError('invalid_deletion_order', 400);
    const grace = body.grace_days ?? 30;
    if (!Number.isSafeInteger(grace) || grace < 1 || grace > 365) return apiError('invalid_grace_days', 400);
    const before = await settings(env);
    await env.DB.prepare('UPDATE storage_overage_settings SET deletion_order=?, grace_days=?, updated_by=?, updated_at=unixepoch() WHERE singleton=1')
      .bind(order, grace, principal.userUuid).run();
    await audit(env, principal.userUuid, 'storage_overage.settings', 'settings', body.reason.trim(), { before, after: { deletion_order: order, grace_days: grace } });
    return listOverages(env);
  }
  const match = /^\/v1\/admin\/storage-overages\/([A-Za-z0-9_-]{1,128})\/extend$/.exec(path);
  if (!match) return apiError('not_found', 404);
  const days = body.days;
  if (!Number.isSafeInteger(days) || days < 1 || days > 90) return apiError('invalid_extension', 400);
  const row = await env.DB.prepare(`SELECT * FROM storage_overages WHERE user_uuid=? AND state IN ('over','removing')`).bind(match[1]).first();
  if (!row) return apiError('storage_overage_not_found', 404);
  const deadline = Math.max(row.deadline_at, epoch()) + days * DAY;
  // An extension stops removal in progress: open requests are withdrawn and the person is reminded again before the new date.
  await env.DB.batch([
    env.DB.prepare(`UPDATE storage_overages SET deadline_at=?, state='over', notices_sent=1, extended_by=?, extend_reason=?, updated_at=unixepoch() WHERE user_uuid=?`)
      .bind(deadline, principal.userUuid, body.reason.trim(), match[1]),
    env.DB.prepare(`UPDATE storage_removal_requests SET state='cancelled', done_at=unixepoch() WHERE user_uuid=? AND state='requested'`).bind(match[1]),
  ]);
  await audit(env, principal.userUuid, 'storage_overage.extend', match[1], body.reason.trim(), { previous_deadline: row.deadline_at, deadline_at: deadline, days });
  await notice(env, match[1], `storage-extended:${row.started_at}:${deadline}`, 'More time to get under your storage limit',
    `Nothing above your limit will be removed before ${dateText(deadline)}. ${advice}`);
  return json({ user_uuid: match[1], deadline_at: deadline });
}

/** Admin Overview counter: people over their limit, and removals waiting for Apps. */
export async function storageOverageCounts(env) {
  const row = await env.DB.prepare(`SELECT (SELECT COUNT(*) FROM storage_overages WHERE state IN ('over','removing')) AS over,
    (SELECT COUNT(*) FROM storage_removal_requests WHERE state='requested') AS removals`).bind().first().catch(() => null);
  return { storage_over_limit: row?.over ?? 0, storage_removals_pending: row?.removals ?? 0 };
}
