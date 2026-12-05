import { apiError, noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { userQuotaCall } from './quota/user-quota.mjs';
import { trackQuotaSubject } from './quota/project.mjs';

export const storageBindingHost = 'billing-storage.internal';
const identifier = '[A-Za-z0-9_-]{1,96}';
const uploadPath = new RegExp(`^/v1/storage/upload/(${identifier})$`);
const objectPath = new RegExp(`^/v1/storage/objects/(${identifier})$`);
const json = (value, status) => Response.json(value, { status, headers: noStore });

async function storagePrincipal(request, env) {
  const authorization = request.headers.get('authorization') ?? '';
  if (!/^Bearer [A-Za-z0-9._-]{1,4096}$/.test(authorization)) return null;
  const response = await env.AUTH_SERVICE.fetch(new URL('/v2/auth/introspect',env.AUTH_SERVER_ORIGIN), {
    method:'POST',headers:{authorization,'content-type':'application/json',
      'x-aryuki-service-authorization':'Bearer ' + env.STORAGE_PILOT_AUTH_TOKEN},
    body:JSON.stringify({ client_id:env.STORAGE_PILOT_APP_ID }),signal:AbortSignal.timeout(6000),redirect:'manual',
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error('Authentication unavailable');
  const data = await response.json();
  return data.active === true && data.client_id === env.STORAGE_PILOT_APP_ID && typeof data.sub === 'string' && data.sub.length > 0
    ? data.sub : null;
}

async function writeObject(request, bucket, reservation) {
  const { object_key: key, reserved } = reservation;
  const declared = request.headers.get('content-length');
  if (!request.body || (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > reserved))) return apiError('invalid_object_size',413);
  const reader = request.body.getReader();
  const buffer = new Uint8Array(reserved);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > reserved) {
        void reader.cancel().catch(() => {});
        return apiError('object_too_large',413);
      }
      buffer.set(value,length);
      length += value.byteLength;
    }
  } finally { reader.releaseLock(); }
  if (length === 0 || (declared !== null && length !== Number(declared))) return apiError('invalid_object_size',400);
  const object = await bucket.put(key,buffer.subarray(0,length),{
    onlyIf:new Headers({ 'if-none-match':'*' }),httpMetadata:{contentType:'application/octet-stream'},
  });
  if (!object) return apiError('object_already_uploaded',409);
  return json({ uploaded_bytes:object.size },201);
}

export async function privateStorage(request, env) {
  const app = env.STORAGE_PILOT_APP_ID;
  const limit = Number(env.STORAGE_PILOT_MAX_BYTES);
  if (env.RELEASE_MODE === 'bootstrap' || !env.PRIVATE_STORAGE || !env.AUTH_SERVICE
      || !new RegExp(`^${identifier}$`).test(app ?? '') || (env.STORAGE_PILOT_AUTH_TOKEN?.length ?? 0) < 24
      || !Number.isSafeInteger(limit) || limit < 0) return apiError('storage_unavailable',503);
  const path = new URL(request.url).pathname;
  const upload = uploadPath.exec(path);
  const object = objectPath.exec(path);
  try {
    const user = await storagePrincipal(request,env);
    if (!user) return apiError('authentication_required',401);
    const call = (operation, body) => userQuotaCall(env,user,'storage-' + operation,{...body,app});
    const bucket = env.PRIVATE_STORAGE;
    if (object && request.method === 'GET') {
      const pointer = await call('read',{ object_id:object[1] });
      if (!pointer.ok) return pointer;
      const row = await pointer.json();
      const data = await bucket.get(row.object_key,{ onlyIf:{ etagMatches:row.etag } });
      if (!data?.body || data.size !== row.bytes) return apiError('storage_object_unavailable',503);
      return new Response(data.body,{headers:{...noStore,'content-type':'application/octet-stream',
        'content-length':String(row.bytes),'content-disposition':'attachment','x-content-type-options':'nosniff',
        'x-aryuki-object-generation':String(row.generation)}});
    }
    if (upload && request.method === 'PUT') {
      const pending = await call('upload',{operation_id:upload[1]});
      if (!pending.ok) return pending;
      const reservation = await pending.json();
      return reservation.state === 'reserved' ? await writeObject(request,bucket,reservation) : apiError('reservation_closed',409);
    }
    if (request.method !== 'POST' || !['reserve','commit','release','remove'].some(value => path === '/v1/storage/' + value)) {
      return apiError('not_found',404);
    }
    const body = await readJsonBody(request,2048);
    if (!body) return apiError('invalid_request',400);
    const operation = path.slice('/v1/storage/'.length);
    const selector = { operation_id:body.operation_id,object_id:body.object_id,generation:body.generation };
    if (operation === 'reserve') {
      if (env.PRIVATE_STORAGE_ENABLED !== 'true') return apiError('storage_reservations_closed',503);
      await trackQuotaSubject(env,user);
      return call('reserve',{...selector,bytes:body.bytes,limit});
    }
    if (operation === 'commit') {
      const pending = await call('upload',selector);
      if (!pending.ok) return pending;
      const reservation = await pending.json();
      if (reservation.state === 'committed') return json(reservation);
      const proof = await bucket.head(reservation.object_key);
      if (!proof) return apiError('object_not_uploaded',409);
      selector.bytes = proof.size;
      selector.etag = proof.etag;
    }
    const result = await call(operation,selector);
    if (!result.ok) return result;
    const { cleanup_key: cleanup, ...publicResult } = await result.json();
    if (cleanup) await bucket.delete(cleanup).catch(() => {});
    return json(publicResult);
  } catch {
    return apiError('storage_unavailable',503);
  }
}
