import { userQuotaCall } from './user-quota.mjs';
import { refreshStorageWarnings,storageProjectionWrite } from './storage-projection.mjs';

export function trackQuotaSubject(env, userUuid) {
  const now = Math.floor(Date.now() / 1000);
  return env.DB.prepare(`INSERT INTO quota_projection_subjects (user_uuid, updated_at, reconcile_at) VALUES (?, ?, ?)
    ON CONFLICT(user_uuid) DO UPDATE SET updated_at = excluded.updated_at, reconcile_at = MIN(reconcile_at, excluded.reconcile_at)`)
    .bind(userUuid, now, now).run();
}

function thresholdMessage(event) {
  if (event.kind !== 'quota_threshold') return null;
  const data = JSON.parse(event.payload);
  if (!['session', 'weekly'].includes(data.window) || ![20,10,0].includes(data.threshold)) throw new Error('Unrecognized quota threshold');
  const label = data.window === 'session' ? '5-hour' : 'Weekly';
  return { title: `${label} usage is at ${data.threshold}% remaining`,
    description: data.threshold ? 'Open Usage to see your remaining plan allowance.' : 'This plan window is exhausted. Open Usage for your next reset.',
    important: data.threshold === 0 ? 1 : 0 };
}

export async function projectQuota(env, userUuid) {
  const response = await userQuotaCall(env, userUuid, 'outbox');
  if (!response.ok) throw new Error('Quota outbox unavailable');
  const { events } = await response.json();
  if (!events.length) return false;
  const checkpoint = await env.DB.prepare('SELECT COALESCE(MAX(sequence),0) AS sequence FROM quota_usage_events WHERE user_uuid = ?')
    .bind(userUuid).first();
  let highWater = checkpoint.sequence;
  const writes = [];
  for (const event of events) {
    if (event.seq <= checkpoint.sequence) {
      const previous = await env.DB.prepare(`SELECT event_id, kind, payload, occurred_at FROM quota_usage_events
        WHERE user_uuid = ? AND sequence = ?`).bind(userUuid, event.seq).first();
      if (!previous || previous.event_id !== event.event_id || previous.kind !== event.kind || previous.payload !== event.payload
          || previous.occurred_at !== event.occurred_at) throw new Error('Quota outbox history mismatch');
      continue;
    }
    if (event.seq !== ++highWater) throw new Error('Quota outbox sequence gap');
    writes.push(env.DB.prepare(`INSERT INTO quota_usage_events (user_uuid,sequence,event_id,kind,payload,occurred_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_uuid, sequence) DO NOTHING`)
      .bind(userUuid, event.seq, event.event_id, event.kind, event.payload, event.occurred_at));
    const notice = thresholdMessage(event);
    const storage = storageProjectionWrite(env.DB,userUuid,event);
    if (storage) writes.push(storage);
    if (notice) writes.push(env.DB.prepare(`INSERT INTO billing_notifications
      (notification_id,user_uuid,category,title,body,source_event_id,important,created_at)
      VALUES (?, ?, 'usage', ?, ?, ?, ?, ?) ON CONFLICT(user_uuid, category, source_event_id) DO NOTHING`)
      .bind(crypto.randomUUID(), userUuid, notice.title, notice.description, event.event_id, notice.important, event.occurred_at));
  }
  if (writes.length) await env.DB.batch(writes);
  const lastStorage = events.findLast(event=>event.kind==='storage_committed' || event.kind==='storage_removed');
  if (lastStorage) await refreshStorageWarnings(env,userUuid,lastStorage.seq);
  const ack = await userQuotaCall(env, userUuid, 'ack', { sequence: events.at(-1).seq });
  if (!ack.ok) throw new Error('Quota outbox acknowledgement failed');
  return true;
}

export async function scanQuotaOutboxes(env) {
  if (!env.USER_QUOTA) return;
  const now = Math.floor(Date.now() / 1000);
  const { results } = await env.DB.prepare(`SELECT user_uuid, updated_at FROM quota_projection_subjects
    WHERE reconcile_at <= ? ORDER BY reconcile_at, user_uuid LIMIT 24`).bind(now).all();
  for (const item of results) {
    let delay;
    try { delay = await projectQuota(env, item.user_uuid) ? 60 : 1800; }
    catch { delay = 300; }
    await env.DB.prepare(`UPDATE quota_projection_subjects SET reconcile_at = ? WHERE user_uuid = ? AND updated_at = ?`)
      .bind(now + delay, item.user_uuid, item.updated_at).run();
  }
}
