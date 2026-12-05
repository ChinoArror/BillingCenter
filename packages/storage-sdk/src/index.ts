import { ApiError, MAX_PROXY_REQUEST_BYTES, storageInteger } from '@aryuki-dev/shared-types';
import type { RequestOptions, StoragePolicy, TransferMode, UploadSession } from '@aryuki-dev/shared-types';
import type { BillingClient } from '@aryuki-dev/billing-sdk';
import type { StorageAdapter, StoredPart, ByteRange } from './adapter.js';
import { planUpload } from './plan.js';
export * from './adapter.js';
export * from './s3.js';
export { planUpload } from './plan.js';

type Statement = {
  bind(...values:unknown[]):Statement;
  first<T>():Promise<T | null>;
  all<T>():Promise<{results:T[]}>;
  run():Promise<{meta:{changes:number}}>;
};
type Database = { prepare(sql:string):Statement; batch(statements:Statement[]):Promise<unknown> };
type Actor = { subject:string; credentials:RequestOptions };
export interface StorageHandlerOptions {
  appId:string;
  db:Database;
  adapter:StorageAdapter;
  billing:BillingClient;
  authenticate(request:Request):Promise<Actor | null>;
  preferMode?(request:Request):TransferMode;
}

type SessionRow = {
  session_id:string; owner:string; client_operation:string; fingerprint:string; object_id:string;
  object_key:string; filename:string; size_bytes:number; base_generation:number; policy_json:string;
  mode:TransferMode; part_size:number; part_count:number; provider_upload_id:string|null; expires_at:number; state:string;
};
type FileRow = {
  object_id:string; owner:string; filename:string; object_key:string; size_bytes:number; etag:string; generation:number; state:string;
};
const prefix='/v1/storage';
const operationId=/^[A-Za-z0-9_-]{1,96}$/;
const objectId=/^[a-f0-9-]{36}$/;
const now=()=>Math.floor(Date.now()/1000);
const headers={'cache-control':'no-store','referrer-policy':'no-referrer'};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers});
const fail=(code:string,status=400)=>json({code,retryable:status===503},status);

function preview(session:SessionRow):UploadSession {
  const policy = JSON.parse(session.policy_json) as StoragePolicy;
  return {
    session_id:session.session_id,object_id:session.object_id,upload_type:session.part_count ? 'multipart':'single',
    transfer_mode:session.mode,size_bytes:session.size_bytes,policy_version:policy.policy_version,
    part_size_bytes:session.part_size,total_parts:session.part_count,concurrency:policy.default_concurrency,
    expires_at:session.expires_at,
    state:session.state === 'allocating' ? 'reserved' : session.state as UploadSession['state'],
  };
}

function fileView(file:FileRow) {
  return {object_id:file.object_id,filename:file.filename,size_bytes:file.size_bytes,generation:file.generation,etag:file.etag};
}

async function bodyOf(request:Request):Promise<Record<string,unknown> | null> {
  if (!request.body || !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? '')
      || Number(request.headers.get('content-length')) > 8192) return null;
  const reader=request.body.getReader();
  const buffer=new Uint8Array(8192);
  let offset=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      if (offset+value.byteLength>buffer.length) {
        void reader.cancel().catch(()=>{});
        return null;
      }
      buffer.set(value,offset);
      offset+=value.byteLength;
    }
    const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,offset)));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null;
  } catch { return null; }
  finally { reader.releaseLock(); }
}

function downloadRange(value:string, total:number):ByteRange | null {
  const match=/^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || total===0 || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix=Number(match[2]);
    return Number.isSafeInteger(suffix) && suffix>0 ? {offset:Math.max(0,total-suffix),length:Math.min(total,suffix)} : null;
  }
  const offset=Number(match[1]);
  const end=match[2] ? Number(match[2]) : total-1;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(end) || offset>=total || end<offset) return null;
  return {offset,length:Math.min(end,total-1)-offset+1};
}

export function createStorageHandler(options:StorageHandlerOptions) {
  const { db,appId,adapter,billing }=options;
  const sessionFor=(id:string,owner:string)=>db.prepare('SELECT * FROM aryuki_uploads WHERE session_id=? AND owner=?')
    .bind(id,owner).first<SessionRow>();
  const fileFor=(id:string,owner:string)=>db.prepare('SELECT * FROM aryuki_files WHERE object_id=? AND owner=?')
    .bind(id,owner).first<FileRow>();

  async function start(request:Request,actor:Actor) {
    const operation=request.headers.get('idempotency-key') ?? '';
    const input=await bodyOf(request);
    if (!operationId.test(operation) || !input || typeof input.filename !== 'string' || input.filename.length > 255
        || /[\u0000-\u001f/\\]/.test(input.filename) || !input.filename.trim() || !storageInteger(input.size_bytes,0,3*1024**3)
        || (input.object_id !== undefined && (typeof input.object_id !== 'string' || !objectId.test(input.object_id)))
        || (input.preferred_transfer_mode !== undefined && input.preferred_transfer_mode !== 'direct' && input.preferred_transfer_mode !== 'proxy')) {
      return fail('invalid_upload_request');
    }
    const preferred=input.preferred_transfer_mode ?? options.preferMode?.(request) ?? 'proxy';
    const fingerprint=JSON.stringify([input.filename,input.size_bytes,input.object_id ?? null,preferred]);
    const select=()=>db.prepare('SELECT * FROM aryuki_uploads WHERE owner=? AND client_operation=?').bind(actor.subject,operation).first<SessionRow>();
    let session=await select();
    if (!session) {
      const target=input.object_id && await fileFor(input.object_id,actor.subject);
      if (input.object_id && (!target || target.state !== 'ready')) return fail('object_not_found',404);
      const policy=await billing.storagePolicy(appId,actor.credentials);
      let plan;
      try { plan=planUpload(policy,input.size_bytes,adapter.modes,preferred); }
      catch (error) { return fail((error as Error).message,409); }
      const id=crypto.randomUUID();
      await db.prepare(`INSERT INTO aryuki_uploads
        (session_id,owner,client_operation,fingerprint,object_id,object_key,filename,size_bytes,base_generation,
          policy_json,mode,part_size,part_count,expires_at,state)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'reserving') ON CONFLICT(owner,client_operation) DO NOTHING`)
        .bind(id,actor.subject,operation,fingerprint,input.object_id ?? crypto.randomUUID(),'aryuki/'+id,input.filename,input.size_bytes,
          target ? target.generation : 0,JSON.stringify(policy),plan.mode,plan.partBytes,plan.parts,now()+policy.reservation_ttl_seconds).run();
      session=await select();
    }
    if (!session || session.fingerprint !== fingerprint) return fail('idempotency_conflict',409);
    if (session.state === 'allocating') return fail('storage_provider_initialization_pending',503);
    if (session.state === 'released' || session.expires_at<=now()) return fail('upload_session_expired',409);
    if (session.state !== 'reserving') return json(preview(session));
    const policy=JSON.parse(session.policy_json) as StoragePolicy;
    const hold=await billing.reserveAttachment({app_id:appId,operation_id:session.session_id,object_id:session.object_id,
      bytes:session.size_bytes,generation:session.base_generation,policy_version:policy.policy_version},actor.credentials);
    if (hold.state !== 'reserved') return fail('reservation_closed',409);
    if (session.part_count) {
      const claimed=await db.prepare("UPDATE aryuki_uploads SET state='allocating',expires_at=? WHERE session_id=? AND state='reserving'")
        .bind(hold.expires_at,session.session_id).run();
      if (!claimed.meta.changes) return fail('storage_provider_initialization_pending',503);
      const providerId=await adapter.createMultipart(session.object_key);
      await db.prepare("UPDATE aryuki_uploads SET provider_upload_id=?,state='uploading' WHERE session_id=? AND state='allocating'")
        .bind(providerId,session.session_id).run();
    } else {
      await db.prepare("UPDATE aryuki_uploads SET state='uploading',expires_at=? WHERE session_id=? AND state='reserving'")
        .bind(hold.expires_at,session.session_id).run();
    }
    const created=await sessionFor(session.session_id,actor.subject);
    return created ? json(preview(created),201) : fail('upload_session_unavailable',503);
  }

  const partSize=(session:SessionRow,n:number)=>Math.min(session.part_size,session.size_bytes-(n-1)*session.part_size);
  async function parts(session:SessionRow) {
    if (!session.provider_upload_id) return [];
    return adapter.listParts ? adapter.listParts(session.object_key,session.provider_upload_id)
      : (await db.prepare('SELECT part_number,etag,size_bytes FROM aryuki_upload_parts WHERE session_id=? ORDER BY part_number')
        .bind(session.session_id).all<StoredPart>()).results;
  }

  async function transfer(request:Request,session:SessionRow,part?:number) {
    if (session.state !== 'uploading' || session.mode !== 'proxy') return fail('upload_unavailable',409);
    if (Boolean(session.part_count) !== (part !== undefined) || (part !== undefined && !storageInteger(part,1,session.part_count))) {
      return fail('invalid_part_number');
    }
    const bytes=part === undefined ? session.size_bytes : partSize(session,part);
    const declared=request.headers.get('content-length');
    if (!request.body || bytes>MAX_PROXY_REQUEST_BYTES || (declared !== null && declared !== String(bytes))) {
      return fail('file_size_mismatch',413);
    }
    if (part === undefined && adapter.put) {
      try { await adapter.put(session.object_key,request.body,bytes); }
      catch (error) { if ((error as Error).message === 'object_already_uploaded') return fail('object_already_uploaded',409); throw error; }
    } else if (part !== undefined && adapter.uploadPart && session.provider_upload_id) {
      const etag=await adapter.uploadPart(session.object_key,session.provider_upload_id,part,request.body,bytes);
      await db.prepare(`INSERT INTO aryuki_upload_parts VALUES (?,?,?,?)
        ON CONFLICT(session_id,part_number) DO UPDATE SET etag=excluded.etag,size_bytes=excluded.size_bytes`)
        .bind(session.session_id,part,etag,bytes).run();
      return json({ part_number:part,etag,size_bytes:bytes });
    } else return fail('transfer_mode_unavailable',409);
    return json({ size_bytes:bytes });
  }

  async function sign(request:Request,session:SessionRow) {
    if (session.state !== 'uploading' || session.mode !== 'direct') return fail('upload_unavailable',409);
    const ttl=Math.min(1800,session.expires_at-now());
    if (ttl<1) return fail('upload_session_expired',409);
    if (!session.part_count && adapter.signPut) {
      return json({ transfers:[{part_number:null,...await adapter.signPut(session.object_key,session.size_bytes,ttl)}] });
    }
    const input=await bodyOf(request);
    const numbers=input?.part_numbers;
    if (!Array.isArray(numbers) || numbers.length<1 || numbers.length>16 || new Set(numbers).size!==numbers.length
        || !numbers.every(n=>storageInteger(n,1,session.part_count))) return fail('invalid_part_number');
    const uploadId=session.provider_upload_id;
    const signPart=adapter.signPart?.bind(adapter);
    if (!uploadId || !signPart) return fail('transfer_mode_unavailable',409);
    const transfers=await Promise.all(numbers.map(async part=>({part_number:part,
      ...await signPart(session.object_key,uploadId,part,partSize(session,part),ttl)})));
    return json({transfers});
  }

  async function complete(session:SessionRow,actor:Actor):Promise<Response> {
    if (session.state === 'ready') {
      const file=await fileFor(session.object_id,actor.subject);
      return file?.object_key === session.object_key && file.state === 'ready' ? json(fileView(file)) : fail('object_not_found',404);
    }
    if (!['uploading','completing','commit_pending'].includes(session.state)) return fail('upload_unavailable',409);
    let stored=await adapter.head(session.object_key);
    if (!stored && session.part_count && session.provider_upload_id) {
      const items=(await parts(session)).sort((a,b)=>a.part_number-b.part_number);
      if (items.length !== session.part_count || items.some((p,i)=>p.part_number!==i+1 || p.size_bytes!==partSize(session,i+1))) {
        return fail('parts_incomplete',409);
      }
      const changed=await db.prepare(`UPDATE aryuki_uploads SET state='completing' WHERE session_id=? AND state IN ('uploading','completing')
        AND (base_generation=0 OR EXISTS(SELECT 1 FROM aryuki_files f WHERE f.object_id=aryuki_uploads.object_id
          AND f.owner=aryuki_uploads.owner AND f.generation=aryuki_uploads.base_generation AND f.state='ready'))`)
        .bind(session.session_id).run();
      if (!changed.meta.changes) return fail('upload_unavailable',409);
      try { await adapter.completeMultipart(session.object_key,session.provider_upload_id,items); }
      catch { if (!await adapter.head(session.object_key)) return fail('storage_provider_unavailable',503); }
      stored=await adapter.head(session.object_key);
    }
    if (!stored || stored.size !== session.size_bytes) return fail('file_size_mismatch',409);
    const claimed=await db.prepare(`UPDATE aryuki_uploads SET state='commit_pending' WHERE session_id=? AND state IN ('uploading','completing','commit_pending')
      AND (base_generation=0 OR EXISTS(SELECT 1 FROM aryuki_files f WHERE f.object_id=aryuki_uploads.object_id
        AND f.owner=aryuki_uploads.owner AND f.generation=aryuki_uploads.base_generation AND f.state='ready'))`)
      .bind(session.session_id).run();
    if (!claimed.meta.changes) {
      const current=await sessionFor(session.session_id,actor.subject);
      return current?.state === 'ready' ? complete(current,actor) : fail('upload_unavailable',409);
    }
    const checked=await billing.commitAttachment({app_id:appId,operation_id:'commit-'+session.session_id,
      reservation_id:session.session_id,object_id:session.object_id,actual_size_bytes:stored.size,
      proof:{provider:adapter.provider,bucket_ref:adapter.bucketRef,object_version:stored.version,etag:stored.etag}},actor.credentials);
    if (checked.state !== 'committed' || checked.generation !== session.base_generation+1) return fail('billing_unavailable',503);
    const current=await adapter.head(session.object_key);
    if (!current || current.etag!==stored.etag || current.version!==stored.version || current.size!==stored.size) return fail('object_version_conflict',409);
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO aryuki_storage_cleanup(object_key) SELECT object_key FROM aryuki_files
        WHERE object_id=? AND owner=? AND generation=? AND state='ready'`).bind(session.object_id,actor.subject,session.base_generation),
      db.prepare(`INSERT INTO aryuki_files(object_id,owner,filename,object_key,size_bytes,etag,generation,state)
        VALUES (?,?,?,?,?,?,?,'ready') ON CONFLICT(object_id) DO UPDATE SET filename=excluded.filename,object_key=excluded.object_key,
          size_bytes=excluded.size_bytes,etag=excluded.etag,generation=excluded.generation,updated_at=unixepoch()
        WHERE aryuki_files.owner=excluded.owner AND aryuki_files.generation=excluded.generation-1 AND aryuki_files.state='ready'`)
        .bind(session.object_id,actor.subject,session.filename,session.object_key,stored.size,stored.etag,checked.generation),
      db.prepare(`UPDATE aryuki_uploads SET state='ready' WHERE session_id=? AND EXISTS
        (SELECT 1 FROM aryuki_files WHERE object_id=? AND object_key=? AND state='ready')`)
        .bind(session.session_id,session.object_id,session.object_key),
    ]);
    const published=await fileFor(session.object_id,actor.subject);
    return published?.object_key === session.object_key ? json(fileView(published)) : fail('generation_conflict',409);
  }

  async function cancel(session:SessionRow,actor:Actor) {
    if (session.state === 'released') return json({state:'released'});
    if (['completing','commit_pending','ready','allocating','reserving'].includes(session.state)) return fail('upload_unavailable',409);
    const claim=await db.prepare("UPDATE aryuki_uploads SET state='cleanup_pending' WHERE session_id=? AND state IN ('uploading','cleanup_pending')")
      .bind(session.session_id).run();
    if (!claim.meta.changes) return fail('upload_unavailable',409);
    if (session.mode === 'direct' && session.expires_at>now()) return fail('cleanup_pending',503);
    if (session.provider_upload_id) await adapter.abortMultipart(session.object_key,session.provider_upload_id);
    await adapter.delete(session.object_key);
    await billing.releaseAttachment({ app_id:appId,operation_id:'cancel-'+session.session_id,resource_type:'reservation',
      resource_id:session.session_id,reason:'canceled' },actor.credentials);
    await db.prepare("UPDATE aryuki_uploads SET state='released' WHERE session_id=?").bind(session.session_id).run();
    return json({state:'released'});
  }

  async function fileRoute(request:Request,actor:Actor,id:string,action:string) {
    const file=await fileFor(id,actor.subject);
    if (!file) return fail('object_not_found',404);
    if (request.method==='DELETE' && !action) {
      if (file.state === 'deleted') return json({state:'released'});
      const claim=await db.prepare(`UPDATE aryuki_files SET state='deleting' WHERE object_id=? AND owner=? AND generation=?
        AND state IN ('ready','deleting') AND NOT EXISTS(SELECT 1 FROM aryuki_uploads u WHERE u.object_id=aryuki_files.object_id
          AND u.owner=aryuki_files.owner AND u.state IN ('completing','commit_pending'))`)
        .bind(id,actor.subject,file.generation).run();
      if (!claim.meta.changes) return fail('object_modification_pending',409);
      await adapter.delete(file.object_key);
      await billing.releaseAttachment({ app_id:appId,operation_id:'remove-'+id+'-'+file.generation,resource_type:'allocation',
        resource_id:id,generation:file.generation,reason:'object_deleted' },actor.credentials);
      await db.prepare("UPDATE aryuki_files SET state='deleted' WHERE object_id=? AND generation=?")
        .bind(id,file.generation).run();
      return json({state:'released'});
    }
    if (file.state!=='ready') return fail('object_not_found',404);
    if (request.method==='GET' && !action) return json(fileView(file));
    if (request.method==='PATCH' && !action) {
      const patch=await bodyOf(request);
      const filename=patch?.filename;
      if (typeof filename!=='string' || !filename.trim() || filename.length>255 || /[\u0000-\u001f/\\]/.test(filename)
          || Object.keys(patch ?? {}).some(field=>field!=='filename')) return fail('invalid_file_metadata');
      const updated=await db.prepare(`UPDATE aryuki_files SET filename=?,updated_at=unixepoch() WHERE object_id=? AND owner=?
        AND generation=? AND state='ready' RETURNING *`).bind(filename,id,actor.subject,file.generation).first<FileRow>();
      return updated ? json(fileView(updated)) : fail('generation_conflict',409);
    }
    if (request.method==='GET' && action==='download') {
      const requested=options.preferMode?.(request);
      return json(requested==='direct' && adapter.signGet ? {mode:'direct',...await adapter.signGet(file.object_key,900)}
        : {mode:'proxy',url:`${prefix}/files/${id}/content`});
    }
    if (!['GET','HEAD'].includes(request.method) || action!=='content') return fail('not_found',404);
    const etag='"'+file.etag+'"';
    const rangeHeader=request.headers.get('range');
    const ifRange=request.headers.get('if-range');
    const partial=Boolean(rangeHeader && (!ifRange || ifRange===etag));
    const range=partial ? downloadRange(rangeHeader!,file.size_bytes) : null;
    if (partial && !range) return new Response(null,{status:416,headers:{...headers,'content-range':`bytes */${file.size_bytes}`}});
    const resultHeaders={...headers,etag,'accept-ranges':'bytes','content-type':'application/octet-stream',
      'content-length':String(range?.length ?? file.size_bytes),'x-content-type-options':'nosniff',
      'content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.filename).replace(/['()]/g,x=>'%'+x.charCodeAt(0).toString(16)),
      ...(range ? {'content-range':`bytes ${range.offset}-${range.offset+range.length-1}/${file.size_bytes}`} : {})};
    if (request.method==='HEAD') {
      const found=await adapter.head(file.object_key);
      return found?.etag===file.etag && found.size===file.size_bytes
        ? new Response(null,{status:range?206:200,headers:resultHeaders}) : fail('storage_object_unavailable',503);
    }
    const stream=await adapter.get(file.object_key,range ?? undefined,file.etag);
    return stream ? new Response(stream,{status:range?206:200,headers:resultHeaders}) : fail('storage_object_unavailable',503);
  }

  return async function fetchStorage(request:Request):Promise<Response | null> {
    const url=new URL(request.url);
    if (!url.pathname.startsWith(prefix+'/')) return null;
    const path=url.pathname.slice(prefix.length);
    try {
      const actor=await options.authenticate(request);
      if (!actor?.subject) return fail('auth_required',401);
      if (request.method==='GET' && path==='/policies') return json(await billing.storagePolicy(appId,actor.credentials));
      if (request.method==='GET' && path==='/usage') return json(await billing.storageBreakdown(appId,actor.credentials));
      if (request.method==='POST' && path==='/uploads') return await start(request,actor);
      if (request.method==='GET' && path==='/files') {
        const after=url.searchParams.get('after') ?? '';
        if (after && !objectId.test(after)) return fail('invalid_cursor');
        const {results}=await db.prepare("SELECT * FROM aryuki_files WHERE owner=? AND state='ready' AND object_id>? ORDER BY object_id LIMIT 51")
          .bind(actor.subject,after).all<FileRow>();
        return json({items:results.slice(0,50).map(fileView),next_after:results.length>50?results[49].object_id:null});
      }
      const file=/^\/files\/([a-f0-9-]{36})(?:\/(download|content))?$/.exec(path);
      if (file) return await fileRoute(request,actor,file[1],file[2] ?? '');
      const upload=/^\/uploads\/([a-f0-9-]{36})(?:\/(content|sign|parts|complete|renew|transfer-mode)(?:\/(\d+))?)?$/.exec(path);
      if (!upload) return fail('not_found',404);
      const session=await sessionFor(upload[1],actor.subject);
      if (!session) return fail('upload_not_found',404);
      if (request.method==='GET' && !upload[2]) return json(preview(session));
      if (request.method==='DELETE' && !upload[2]) return await cancel(session,actor);
      if (session.expires_at<=now() && session.state!=='commit_pending' && session.state!=='ready') return fail('upload_session_expired',409);
      if (request.method==='PUT' && upload[2]==='content') return await transfer(request,session);
      if (request.method==='PUT' && upload[2]==='parts' && upload[3]) return await transfer(request,session,Number(upload[3]));
      if (request.method==='GET' && upload[2]==='parts' && !upload[3]) return json({items:await parts(session)});
      if (request.method==='POST' && upload[2]==='sign') return await sign(request,session);
      if (request.method==='POST' && upload[2]==='complete') return await complete(session,actor);
      if (request.method==='POST' && upload[2]==='renew') {
        const operation=request.headers.get('idempotency-key') ?? '';
        const body=await bodyOf(request);
        if (!operationId.test(operation) || !storageInteger(body?.ttl_seconds,60,86400)) return fail('invalid_reservation_ttl');
        const result=await billing.renewAttachment({app_id:appId,operation_id:operation,reservation_id:session.session_id,
          ttl_seconds:body.ttl_seconds},actor.credentials);
        await db.prepare('UPDATE aryuki_uploads SET expires_at=MAX(expires_at,?) WHERE session_id=?')
          .bind(result.expires_at,session.session_id).run();
        return json({...preview(session),expires_at:Math.max(session.expires_at,result.expires_at)});
      }
      if (request.method==='POST' && upload[2]==='transfer-mode') {
        const body=await bodyOf(request);
        const mode=body?.mode;
        const policy=JSON.parse(session.policy_json) as StoragePolicy;
        if (session.state !== 'uploading' || (mode!=='proxy' && mode!=='direct') || !adapter.modes.includes(mode)
            || !policy.allowed_transfer_modes.includes(mode) || (mode==='proxy' && session.part_size>MAX_PROXY_REQUEST_BYTES)) {
          return fail('transfer_mode_unavailable',409);
        }
        await db.prepare("UPDATE aryuki_uploads SET mode=? WHERE session_id=? AND state='uploading'").bind(mode,session.session_id).run();
        return json({...preview(session),transfer_mode:mode});
      }
      return fail('not_found',404);
    } catch (error) {
      return error instanceof ApiError ? fail(error.code,error.status)
        : fail('storage_provider_unavailable',503);
    }
  };
}

export async function reconcilePrivateStorage(db:Database,adapter:StorageAdapter) {
  const stale=await db.prepare(`SELECT * FROM aryuki_uploads WHERE expires_at<=?
    AND state IN ('uploading','cleanup_pending') ORDER BY expires_at LIMIT 24`).bind(now()-300).all<SessionRow>();
  for (const session of stale.results) {
    const claim=await db.prepare(`UPDATE aryuki_uploads SET state='cleanup_pending' WHERE session_id=?
      AND state IN ('uploading','cleanup_pending') AND expires_at<=?`).bind(session.session_id,now()-300).run();
    if (!claim.meta.changes) continue;
    try {
      if (session.provider_upload_id) await adapter.abortMultipart(session.object_key,session.provider_upload_id);
      await adapter.delete(session.object_key);
      await db.prepare("UPDATE aryuki_uploads SET state='released' WHERE session_id=? AND state='cleanup_pending'")
        .bind(session.session_id).run();
    } catch { /* Keep the required cleanup state for the next scheduled attempt. */ }
  }
  const displaced=await db.prepare(`SELECT q.object_key FROM aryuki_storage_cleanup q
    WHERE NOT EXISTS(SELECT 1 FROM aryuki_files f WHERE f.object_key=q.object_key AND f.state<>'deleted')
    ORDER BY created_at LIMIT 24`).all<{object_key:string}>();
  for (const key of displaced.results) {
    try {
      await adapter.delete(key.object_key);
      await db.prepare('DELETE FROM aryuki_storage_cleanup WHERE object_key=?').bind(key.object_key).run();
    } catch { /* R2 deletion and queue acknowledgement can be retried independently. */ }
  }
}
