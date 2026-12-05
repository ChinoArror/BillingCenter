export const storageTables = [
  `CREATE TABLE IF NOT EXISTS storage_uploads (app TEXT NOT NULL, operation TEXT NOT NULL, object_id TEXT NOT NULL,
    base_generation INTEGER NOT NULL, reserved INTEGER NOT NULL, object_key TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL,
    state TEXT NOT NULL, etag TEXT, actual INTEGER, PRIMARY KEY(app,operation))`,
  `CREATE TABLE IF NOT EXISTS storage_objects (app TEXT NOT NULL, object_id TEXT NOT NULL, generation INTEGER NOT NULL,
    bytes INTEGER NOT NULL, object_key TEXT, etag TEXT, PRIMARY KEY(app,object_id))`,
  'CREATE INDEX IF NOT EXISTS storage_upload_expiry ON storage_uploads(state,expires_at)',
  `CREATE TABLE IF NOT EXISTS storage_command_receipts (app TEXT NOT NULL,kind TEXT NOT NULL,operation_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,response TEXT NOT NULL,PRIMARY KEY(app,kind,operation_id))`,
];

export const storageOperations = ['storage-reserve','storage-upload','storage-commit','storage-release','storage-read','storage-remove'];
export const meteringOperations = ['storage-meter-summary','storage-meter-breakdown','storage-meter-reserve','storage-meter-commit',
  'storage-meter-release','storage-meter-renew','storage-meter-reservation','storage-meter-allocation','storage-meter-admin-reservations'];
const id = /^[A-Za-z0-9_-]{1,96}$/;
const integer = (value, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const json = (data,status=200) => Response.json(data,{status,headers:{'cache-control':'no-store'}});
const error = (code,status=400) => json({code},status);
const maxUpload = 8 * 1024 * 1024;

export function extendStorageTables(db) {
  const names = new Set(db.all('PRAGMA table_info(storage_uploads)').map(column => column.name));
  if (!names.has('policy_json')) db.run('ALTER TABLE storage_uploads ADD COLUMN policy_json TEXT');
  if (!names.has('max_expires_at')) db.run('ALTER TABLE storage_uploads ADD COLUMN max_expires_at INTEGER');
  if (!names.has('proof_json')) db.run('ALTER TABLE storage_uploads ADD COLUMN proof_json TEXT');
  if (!names.has('request_json')) db.run('ALTER TABLE storage_uploads ADD COLUMN request_json TEXT');
}

export function storageUsage(db, limit, now, app = null) {
  const used = db.first('SELECT COALESCE(sum(bytes),0) AS total FROM storage_objects WHERE (? IS NULL OR app=?)',app,app).total;
  const held = db.first(`SELECT COALESCE(sum(reserved),0) AS total FROM storage_uploads WHERE state='reserved'
    AND expires_at>? AND (? IS NULL OR app=?)`,now,app,app).total;
  return { used_bytes:used,reserved_bytes:held,limit_bytes:limit,available_bytes:Math.max(0,limit-used-held),
    overage_bytes:Math.max(0,used-limit),overage_with_reservations_bytes:Math.max(0,used+held-limit) };
}

function publicReservation(row, now) {
  return {
    state:row.state === 'reserved' && row.expires_at <= now ? 'expired' : row.state,
    reservation_id:row.operation,object_id:row.object_id,generation:row.base_generation,
    reserved_bytes:row.reserved,expires_at:row.expires_at,
    ...(row.actual !== null ? {actual_size_bytes:row.actual,generation:row.base_generation+1} : {}),
  };
}

export function storageOperation(db, op, body, now) {
  const { app, operation_id: operation, object_id: object, generation, bytes, limit, etag, policy } = body;
  if (typeof app !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(app)) return error('invalid_storage_app');
  if (op === 'storage-read' || op === 'storage-remove') {
    if (typeof object !== 'string' || !id.test(object)) return error('invalid_object');
    const current = db.first('SELECT * FROM storage_objects WHERE app=? AND object_id=?',app,object);
    if (!current?.object_key) {
      if (op === 'storage-remove' && current?.generation === generation + 1) return json({ state:'removed' });
      return error('object_not_found',404);
    }
    if (op === 'storage-read') return json(current);
    if (generation !== current.generation) return error('generation_conflict',409);
    db.run('UPDATE storage_objects SET generation=generation+1,bytes=0,object_key=NULL,etag=NULL WHERE app=? AND object_id=?',app,object);
    db.emit('storage:remove:' + JSON.stringify([app,object,generation]),'storage_removed',{ app,object_id:object,generation:generation+1 },now);
    return json({ state:'removed',cleanup_key:current.object_key });
  }
  if (typeof operation !== 'string' || !id.test(operation)) return error('invalid_operation');
  const upload = db.first('SELECT * FROM storage_uploads WHERE app=? AND operation=?',app,operation);
  if (op === 'storage-reserve') {
    if (typeof object !== 'string' || !id.test(object) || !integer(generation) || !integer(bytes,policy?.max_file_size_bytes ?? maxUpload)
        || (!bytes && !policy?.allow_empty) || !integer(limit)) return error('invalid_storage_reservation');
    if (upload) {
      if (upload.object_id !== object || upload.base_generation !== generation || upload.reserved !== bytes
          || Boolean(upload.policy_json) !== Boolean(policy)
          || (policy && upload.request_json !== JSON.stringify(body.command))) return error('operation_conflict',409);
      if (policy) return json({...publicReservation(upload,now),available_bytes:storageUsage(db,limit,now).available_bytes});
      if (upload.state !== 'reserved' || upload.expires_at <= now) return error('reservation_closed',409);
      return json({ expires_at:upload.expires_at });
    }
    if (policy && !policy.enabled) return error('storage_reservations_closed',503);
    const current = db.first('SELECT generation FROM storage_objects WHERE app=? AND object_id=?',app,object);
    if ((current?.generation ?? 0) !== generation) return error('generation_conflict',409);
    const totals = storageUsage(db,limit,now);
    if (totals.used_bytes + totals.reserved_bytes > limit - bytes) return error('storage_quota_exceeded',409);
    if (policy && db.first(`SELECT COUNT(*) AS total FROM storage_uploads WHERE app=? AND state='reserved' AND expires_at>?`,
      app,now).total >= policy.max_active_uploads) return error('upload_limit_exceeded',409);
    const expires = now + (body.ttl_seconds ?? policy?.reservation_ttl_seconds ?? 900);
    db.run(`INSERT INTO storage_uploads (app,operation,object_id,base_generation,reserved,object_key,expires_at,state,
      policy_json,max_expires_at,request_json) VALUES (?,?,?,?,?,?,?,'reserved',?,?,?)`,app,operation,object,generation,bytes,
      (policy ? 'allocation/' : 'attachments/') + crypto.randomUUID(),expires,policy ? JSON.stringify(policy) : null,
      policy ? now + policy.max_session_lifetime_seconds : null,policy ? JSON.stringify(body.command) : null);
    if (policy) return json({state:'reserved',reservation_id:operation,object_id:object,generation,
      reserved_bytes:bytes,expires_at:expires,available_bytes:totals.available_bytes-bytes});
    return json({ expires_at:expires });
  }
  if (!upload) return error('reservation_not_found',404);
  if (op === 'storage-release') {
    if (upload.state === 'committed') return error('reservation_closed',409);
    db.run("UPDATE storage_uploads SET state='released' WHERE app=? AND operation=?",app,operation);
    return json({ state:'released',cleanup_key:upload.object_key });
  }
  if (upload.state === 'committed' && ['storage-commit','storage-upload'].includes(op)) {
    return json({ state:'committed',object_id:upload.object_id,generation:upload.base_generation + 1,bytes:upload.actual });
  }
  if (upload.state !== 'reserved' || upload.expires_at <= now) return error('reservation_closed',409);
  if (op === 'storage-upload') return json({ state:'reserved',object_key:upload.object_key,reserved:upload.reserved });
  const snapshot = upload.policy_json ? JSON.parse(upload.policy_json) : null;
  if (!integer(bytes,snapshot?.max_file_size_bytes ?? maxUpload) || (!bytes && !snapshot?.allow_empty) || bytes > upload.reserved
      || Boolean(snapshot) !== Boolean(body.proof) || typeof etag !== 'string' || !etag || etag.length > 128) return error('invalid_object_proof');
  const current = db.first('SELECT * FROM storage_objects WHERE app=? AND object_id=?',app,upload.object_id);
  if ((current?.generation ?? 0) !== upload.base_generation) return error('generation_conflict',409);
  const next = upload.base_generation + 1;
  db.run(`INSERT INTO storage_objects (app,object_id,generation,bytes,object_key,etag) VALUES (?,?,?,?,?,?)
    ON CONFLICT(app,object_id) DO UPDATE SET generation=excluded.generation,bytes=excluded.bytes,
    object_key=excluded.object_key,etag=excluded.etag`,app,upload.object_id,next,bytes,upload.object_key,etag);
  db.run("UPDATE storage_uploads SET state='committed',etag=?,actual=?,proof_json=? WHERE app=? AND operation=?",etag,bytes,
    body.proof ? JSON.stringify(body.proof) : null,app,operation);
  db.emit('storage:commit:' + JSON.stringify([app,operation]),'storage_committed',{ app,object_id:upload.object_id,generation:next,bytes },now);
  return json({ state:'committed',object_id:upload.object_id,generation:next,bytes,cleanup_key:current?.object_key });
}

export function executeMeter(db, verb, body, now) {
  const { app, limit, reservation_id: reservation, operation_id: operation } = body;
  const lookup = () => db.first('SELECT * FROM storage_uploads WHERE app=? AND operation=? AND policy_json IS NOT NULL',app,reservation);
  if (verb === 'admin-reservations') {
    const items = db.all(`SELECT * FROM storage_uploads WHERE policy_json IS NOT NULL AND state='reserved'
      AND (? IS NULL OR app=?) ORDER BY expires_at,app,operation LIMIT 100`,app,app);
    return json({ items:items.map(item=>({app_id:item.app,...publicReservation(item,now)})) });
  }
  if (verb === 'summary' || verb === 'breakdown') return json(storageUsage(db,limit,now,verb === 'summary' ? null : app));
  if (verb === 'allocation') {
    const current = db.first(`SELECT generation,bytes FROM storage_objects WHERE app=? AND object_id=? AND object_key LIKE 'allocation/%'`
      ,app,body.object_id);
    return current ? json({ object_id:body.object_id,...current }) : error('allocation_not_found',404);
  }
  if (verb === 'reservation') {
    const row = lookup();
    return row ? json(publicReservation(row,now)) : error('reservation_not_found',404);
  }
  if (typeof operation !== 'string' || !id.test(operation)) return error('invalid_operation');
  const fingerprint = JSON.stringify(body.command);
  const prior = db.first('SELECT fingerprint,response FROM storage_command_receipts WHERE app=? AND kind=? AND operation_id=?',app,verb,operation);
  if (prior) return prior.fingerprint === fingerprint ? json(JSON.parse(prior.response)) : error('operation_conflict',409);

  if (verb === 'reserve') return storageOperation(db,'storage-reserve',body,now);
  if (verb === 'release' && body.resource_type === 'allocation') {
    const current = db.first('SELECT object_key FROM storage_objects WHERE app=? AND object_id=?',app,body.object_id);
    if (!current?.object_key?.startsWith('allocation/')) return error('allocation_not_found',404);
    const removed = storageOperation(db,'storage-remove',body,now);
    if (!removed.ok) return removed;
    return receipt(db,app,verb,operation,fingerprint,{state:'released',object_id:body.object_id,generation:body.generation});
  }
  const row = lookup();
  if (!row) return error('reservation_not_found',404);
  if (verb === 'renew') {
    if (row.state !== 'reserved' || row.expires_at <= now) return error('reservation_closed',409);
    const policy = JSON.parse(row.policy_json);
    const newExpiry = Math.max(row.expires_at,Math.min(now+Math.min(body.ttl_seconds,policy.reservation_ttl_seconds),row.max_expires_at));
    db.run('UPDATE storage_uploads SET expires_at=? WHERE app=? AND operation=?',newExpiry,app,reservation);
  } else if (verb === 'commit') {
    if (row.object_id !== body.object_id || (row.state === 'committed'
        && (row.actual !== body.bytes || row.proof_json !== JSON.stringify(body.proof)))) return error('operation_conflict',409);
    const committed = storageOperation(db,'storage-commit',{...body,operation_id:reservation},now);
    if (!committed.ok) return committed;
  } else {
    const released = storageOperation(db,'storage-release',{...body,operation_id:reservation},now);
    if (!released.ok) return released;
  }
  return receipt(db,app,verb,operation,fingerprint,publicReservation(lookup(),now));
}

function receipt(db,app,verb,operation,fingerprint,response) {
  db.run('INSERT INTO storage_command_receipts VALUES (?,?,?,?,?)',app,verb,operation,fingerprint,JSON.stringify(response));
  return json(response);
}
