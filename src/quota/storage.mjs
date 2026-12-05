export const storageTables = [
  `CREATE TABLE IF NOT EXISTS storage_uploads (app TEXT NOT NULL, operation TEXT NOT NULL, object_id TEXT NOT NULL,
    base_generation INTEGER NOT NULL, reserved INTEGER NOT NULL, object_key TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL,
    state TEXT NOT NULL, etag TEXT, actual INTEGER, PRIMARY KEY(app,operation))`,
  `CREATE TABLE IF NOT EXISTS storage_objects (app TEXT NOT NULL, object_id TEXT NOT NULL, generation INTEGER NOT NULL,
    bytes INTEGER NOT NULL, object_key TEXT, etag TEXT, PRIMARY KEY(app,object_id))`,
  'CREATE INDEX IF NOT EXISTS storage_upload_expiry ON storage_uploads(state,expires_at)',
];

export const storageOperations = ['storage-reserve','storage-upload','storage-commit','storage-release','storage-read','storage-remove'];
const id = /^[A-Za-z0-9_-]{1,96}$/;
const integer = (value, max = 1_000_000_000_000) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const json = (data,status=200) => Response.json(data,{status,headers:{'cache-control':'no-store'}});
const error = (code,status=400) => json({code},status);
const maxUpload = 8 * 1024 * 1024;

export function storageOperation(db, op, body, now) {
  const { app, operation_id: operation, object_id: object, generation, bytes, limit, etag } = body;
  if (typeof app !== 'string' || !id.test(app)) return error('invalid_storage_app');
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
    db.emit('storage:remove:' + JSON.stringify([app,object,generation]),'storage_removed',{ app, object_id:object, generation },now);
    return json({ state:'removed',cleanup_key:current.object_key });
  }
  if (typeof operation !== 'string' || !id.test(operation)) return error('invalid_operation');
  const upload = db.first('SELECT * FROM storage_uploads WHERE app=? AND operation=?',app,operation);
  if (op === 'storage-reserve') {
    if (typeof object !== 'string' || !id.test(object) || !integer(generation) || !integer(bytes,maxUpload)
        || !bytes || !integer(limit)) return error('invalid_storage_reservation');
    if (upload) {
      if (upload.object_id !== object || upload.base_generation !== generation || upload.reserved !== bytes) return error('operation_conflict',409);
      if (upload.state !== 'reserved' || upload.expires_at <= now) return error('reservation_closed',409);
      return json({ expires_at:upload.expires_at });
    }
    const current = db.first('SELECT generation FROM storage_objects WHERE app=? AND object_id=?',app,object);
    if ((current?.generation ?? 0) !== generation) return error('generation_conflict',409);
    const used = db.first('SELECT COALESCE(sum(bytes),0) AS total FROM storage_objects').total;
    const held = db.first("SELECT COALESCE(sum(reserved),0) AS total FROM storage_uploads WHERE state='reserved' AND expires_at>?",now).total;
    if (used + held + bytes > limit) return error('storage_quota_exceeded',409);
    const expires = now + 900;
    db.run("INSERT INTO storage_uploads VALUES (?,?,?,?,?,?,?,'reserved',NULL,NULL)",
      app,operation,object,generation,bytes,'attachments/' + crypto.randomUUID(),expires);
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
  if (!integer(bytes,maxUpload) || !bytes || bytes > upload.reserved || typeof etag !== 'string' || !etag || etag.length > 128) return error('invalid_object_proof');
  const current = db.first('SELECT * FROM storage_objects WHERE app=? AND object_id=?',app,upload.object_id);
  if ((current?.generation ?? 0) !== upload.base_generation) return error('generation_conflict',409);
  const next = upload.base_generation + 1;
  db.run(`INSERT INTO storage_objects (app,object_id,generation,bytes,object_key,etag) VALUES (?,?,?,?,?,?)
    ON CONFLICT(app,object_id) DO UPDATE SET generation=excluded.generation,bytes=excluded.bytes,
    object_key=excluded.object_key,etag=excluded.etag`,app,upload.object_id,next,bytes,upload.object_key,etag);
  db.run("UPDATE storage_uploads SET state='committed',etag=?,actual=? WHERE app=? AND operation=?",etag,bytes,app,operation);
  db.emit('storage:commit:' + JSON.stringify([app,operation]),'storage_committed',{ app,object_id:upload.object_id,generation:next,bytes },now);
  return json({ state:'committed',object_id:upload.object_id,generation:next,bytes,cleanup_key:current?.object_key });
}
