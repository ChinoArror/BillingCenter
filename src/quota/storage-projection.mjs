export function storageProjectionWrite(db,userUuid,event) {
  if (!['storage_committed','storage_removed'].includes(event.kind)) return null;
  const value=JSON.parse(event.payload);
  const bytes=event.kind==='storage_removed' ? 0 : value.bytes;
  if (typeof value.app!=='string' || typeof value.object_id!=='string' || !Number.isSafeInteger(value.generation)
      || !Number.isSafeInteger(bytes) || bytes<0) throw new Error('Invalid storage allocation event');
  return db.prepare(`INSERT INTO storage_allocation_projection VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(user_uuid,app_id,object_id) DO UPDATE SET generation=excluded.generation,bytes=excluded.bytes,
      sequence=excluded.sequence,observed_at=excluded.observed_at WHERE sequence<excluded.sequence`)
    .bind(userUuid,value.app,value.object_id,value.generation,bytes,event.seq,event.occurred_at);
}

export async function refreshStorageWarnings(env,user,sequence) {
  const thresholds = typeof env.STORAGE_ALERT_THRESHOLDS==='string'
    ? [...new Set(env.STORAGE_ALERT_THRESHOLDS.split(',').map(x=>Number(x.trim())))].filter(n=>Number.isInteger(n) && n>0 && n<=100).slice(0,8)
    : [80,90,100];
  if (!thresholds.length) return;
  const db=env.DB;
  const [confirmed,active] = await Promise.all([
    db.prepare('SELECT COALESCE(SUM(bytes),0) AS bytes FROM storage_allocation_projection WHERE user_uuid=?').bind(user).first(),
    db.prepare(`SELECT COALESCE(SUM(bytes),0) AS bytes FROM storage_capacity_grants
      WHERE user_uuid=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>unixepoch())`).bind(user).first(),
  ]);
  const used=confirmed.bytes;
  const limit=active.bytes;
  if (!Number.isSafeInteger(used) || !Number.isSafeInteger(limit)) throw new Error('Invalid storage threshold balance');
  const statements=[];
  for (const percent of thresholds) {
    const above = used>0 && (limit===0 || BigInt(used)*100n>=BigInt(limit)*BigInt(percent));
    if (above) {
      statements.push(db.prepare(`INSERT INTO billing_notifications (notification_id,user_uuid,category,title,body,important,source_event_id,created_at)
        SELECT ?,?,'storage',?,?,?,?,unixepoch() WHERE NOT EXISTS (
          SELECT 1 FROM storage_threshold_state WHERE user_uuid=? AND percent=? AND (above=1 OR sequence>?))
        ON CONFLICT(user_uuid,category,source_event_id) DO NOTHING`).bind(crypto.randomUUID(),user,
        percent===100?'Storage capacity reached':`Storage is at least ${percent}% full`,
        'Open Usage to view your current storage allocation.',percent===100?1:0,`storage:${sequence}:${percent}`,user,percent,sequence));
    }
    statements.push(db.prepare(`INSERT INTO storage_threshold_state VALUES (?,?,?,?)
      ON CONFLICT(user_uuid,percent) DO UPDATE SET above=excluded.above,sequence=excluded.sequence
      WHERE sequence<=excluded.sequence`).bind(user,percent,Number(above),sequence));
  }
  await db.batch(statements);
}
