import { parseStoragePolicy, MAX_FILE_BYTES, storageIdentifier, storageInteger } from '../packages/shared-types/src/storage.ts';
import { apiError, noStore } from './account-session.mjs';
import { requireBillingAdmin } from './admin.mjs';
import { readStorageRegistry } from './storage-registry.mjs';
import { readJsonBody } from './json-body.mjs';
import { projectQuota,trackQuotaSubject } from './quota/project.mjs';
import { userQuotaCall } from './quota/user-quota.mjs';
import { removalsForApp } from './storage-overage.mjs';

export const storageControlHost = 'billing-storage-control.internal';
const resourceId = /^[A-Za-z0-9_-]{1,96}$/;
const isResourceId = value => typeof value === 'string' && resourceId.test(value);
const isAppId = value => typeof value === 'string' && storageIdentifier.test(value);
const json = value => Response.json(value,{headers:noStore});

async function authorizedApp(request,env,appId) {
  const authorization = request.headers.get('authorization') ?? '';
  const service = request.headers.get('x-aryuki-service-authorization') ?? '';
  if (!/^Bearer [A-Za-z0-9._~-]{1,4096}$/.test(authorization) || !/^Bearer [A-Za-z0-9._~-]{24,512}$/.test(service)) {
    return apiError('authentication_required',401);
  }
  const upstream = new Request(new URL('/v2/auth/introspect',env.AUTH_SERVER_ORIGIN),{
    method:'POST',headers:{authorization,'x-aryuki-service-authorization':service,'content-type':'application/json'},
    body:JSON.stringify({client_id:appId,required_scope:'storage:meter'}),redirect:'manual',signal:AbortSignal.timeout(6000),
  });
  if (new URL(upstream.url).protocol !== 'https:') return apiError('storage_auth_unavailable',503);
  const response = await (env.AUTH_SERVICE ? env.AUTH_SERVICE.fetch(upstream) : fetch(upstream));
  if (response.status === 401 || response.status === 403) return apiError('storage_access_denied',403);
  if (!response.ok) return apiError('storage_auth_unavailable',503);
  const result = await response.json();
  if (result.active !== true || result.client_id !== appId || typeof result.sub !== 'string' || !result.sub
      || result.storage?.protocol_version !== 1 || !isAppId(result.storage.policy_id)) return apiError('storage_access_denied',403);
  return { userUuid:result.sub, storage:result.storage };
}

export async function storageLimit(env,userUuid) {
  const row = await env.DB.prepare(`SELECT COALESCE(sum(bytes),0) AS bytes FROM storage_capacity_grants
    WHERE user_uuid=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>unixepoch())`).bind(userUuid).first();
  if (!storageInteger(row?.bytes,0,Number.MAX_SAFE_INTEGER)) throw new Error('Invalid storage capacity balance');
  return row.bytes;
}

function policyFor(env,appId,policyId) {
  return env.DB.prepare(`SELECT policy_json FROM storage_policy_versions WHERE app_id=? AND policy_id=? ORDER BY version DESC LIMIT 1`)
    .bind(appId,policyId).first();
}

function proofOf(value) {
  if (!value || !isAppId(value.provider) || !isAppId(value.bucket_ref) || typeof value.object_version !== 'string'
      || typeof value.etag !== 'string' || !/^[\w.-]{1,128}$/.test(value.object_version)
      || !/^[\w".-]{1,128}$/.test(value.etag)) return null;
  return { provider:value.provider,bucket_ref:value.bucket_ref,object_version:value.object_version,etag:value.etag };
}

export async function storageControl(path,request,env) {
  const match = /^\/v1\/storage\/(policies|reservations|allocations)\/([A-Za-z0-9_.-]+)$/.exec(path);
  const command = /^\/v1\/storage\/(reserve|commit|release|renew)$/.exec(path)?.[1];
  if (!match && !command && path !== '/v1/storage/breakdown' && path !== '/v1/storage/history' && path !== '/v1/storage/removals') return null;
  if (request.method !== (command ? 'POST' : 'GET')) return apiError('method_not_allowed',405);
  if (env.RELEASE_MODE === 'bootstrap' || (!env.AUTH_SERVICE && env.AUTH_HTTP_ENABLED !== 'true')) return apiError('storage_unavailable',503);
  try {
    const body = command ? await readJsonBody(request,4096) : null;
    const params = new URL(request.url).searchParams;
    const app = command ? body?.app_id : match?.[1] === 'policies' ? match[2] : params.get('app_id');
    if (!isAppId(app)) return apiError('invalid_storage_app',400);
    const principal = await authorizedApp(request,env,app);
    if (principal instanceof Response) return principal;
    const { userUuid,storage } = principal;
    const call = (op,input={}) => userQuotaCall(env,userUuid,'storage-meter-' + op,{...input,app});
    const registry = await env.DB.prepare(`SELECT status,registry_version,storage_policy_id,storage_protocol_version,storage_enabled
      FROM registered_apps WHERE app_id=?`).bind(app).first();
    if (!registry || registry.status !== 'active') return apiError('app_access_denied',403);
    if (!command) {
      if (match?.[1] === 'policies') {
        const row = await policyFor(env,app,storage.policy_id);
        const policy = row && parseStoragePolicy(JSON.parse(row.policy_json));
        return policy ? json(policy) : apiError('storage_policy_not_found',404);
      }
      if (match) {
        if (!isResourceId(match[2])) return apiError('invalid_storage_id',400);
        return match[1] === 'reservations' ? call('reservation',{reservation_id:match[2]})
          : call('allocation',{object_id:match[2]});
      }
      if (path.endsWith('/breakdown')) return call('breakdown',{limit:await storageLimit(env,userUuid)});
      // Files Billing asked this App to delete for the person (storage over the limit past its deadline). The App deletes
      // each one, then releases the allocation with reason object_deleted as usual.
      if (path.endsWith('/removals')) return json(await removalsForApp(env,userUuid,app));
      const before = params.has('before') ? Number(params.get('before')) : Number.MAX_SAFE_INTEGER;
      if (!storageInteger(before,1,Number.MAX_SAFE_INTEGER)) return apiError('invalid_cursor',400);
      const { results } = await env.DB.prepare(`SELECT sequence,kind,payload,occurred_at FROM quota_usage_events
        WHERE user_uuid=? AND sequence<? AND kind IN ('storage_committed','storage_removed') AND json_extract(payload,'$.app')=?
        ORDER BY sequence DESC LIMIT 51`).bind(userUuid,before,app).all();
      const items = results.slice(0,50).map(row => ({ ...row,payload:JSON.parse(row.payload) }));
      return json({ items,next_before:results.length>50 ? items.at(-1).sequence : null });
    }

    const op = body.operation_id;
    if (!isResourceId(op) || op !== request.headers.get('idempotency-key')) return apiError('invalid_operation',400);
    if (command === 'reserve') {
      if (registry.registry_version !== storage.registry_version || registry.storage_policy_id !== storage.policy_id
          || registry.storage_protocol_version !== storage.protocol_version || registry.storage_enabled !== 1) return apiError('registry_version_conflict',409);
      const row = await policyFor(env,app,storage.policy_id);
      const policy = row && parseStoragePolicy(JSON.parse(row.policy_json));
      if (!policy) return apiError('storage_policy_not_found',404);
      if (body.policy_version !== policy.policy_version) return apiError('policy_version_conflict',409);
      const generation = body.generation ?? 0;
      const ttl = body.ttl_seconds ?? policy.reservation_ttl_seconds;
      if (!isResourceId(body.object_id) || !storageInteger(body.bytes,policy.allow_empty ? 0 : 1,policy.max_file_size_bytes)
          || !storageInteger(generation,0,Number.MAX_SAFE_INTEGER) || !storageInteger(ttl,60,policy.reservation_ttl_seconds)) {
        return apiError('invalid_storage_reservation',400);
      }
      const input = {object_id:body.object_id,generation,bytes:body.bytes,policy_version:body.policy_version,ttl_seconds:ttl};
      await trackQuotaSubject(env,userUuid);
      return call('reserve',{...input,operation_id:op,limit:await storageLimit(env,userUuid),policy,command:input});
    }

    if (command === 'release' && body.resource_type === 'allocation') {
      if (!isResourceId(body.resource_id) || !storageInteger(body.generation,1,Number.MAX_SAFE_INTEGER)
          || body.reason !== 'object_deleted') return apiError('invalid_storage_release',400);
      const input = { resource_type:'allocation',object_id:body.resource_id,generation:body.generation,reason:body.reason };
      // Every command that changes recorded storage marks the person for projection, not only reserve: otherwise a
      // release after an idle period waits for the idle reconcile (30 minutes) before Billing's totals change.
      await trackQuotaSubject(env,userUuid);
      return call(command,{...input,operation_id:op,command:input});
    }
    const reservationId = command === 'release' ? body.resource_id : body.reservation_id;
    if (!isResourceId(reservationId)) return apiError('invalid_reservation_id',400);
    let input = { reservation_id:reservationId };
    if (command === 'commit') {
      const proof = proofOf(body.proof);
      if (!proof || !isResourceId(body.object_id) || !storageInteger(body.actual_size_bytes,0,MAX_FILE_BYTES)) {
        return apiError('invalid_object_proof',400);
      }
      input = {...input,object_id:body.object_id,bytes:body.actual_size_bytes,proof,etag:proof.etag};
    } else if (command === 'renew') {
      if (!storageInteger(body.ttl_seconds,60,86_400)) return apiError('invalid_reservation_ttl',400);
      input = {...input,ttl_seconds:body.ttl_seconds};
    } else if (body.resource_type !== 'reservation' || !['canceled','expired','upload_failed'].includes(body.reason)) {
      return apiError('invalid_storage_release',400);
    } else {
      input = {...input,resource_type:'reservation',reason:body.reason};
    }
    if (command !== 'renew') await trackQuotaSubject(env,userUuid);
    return call(command,{...input,operation_id:op,command:input});
  } catch { return apiError('storage_unavailable',503); }
}

export async function storagePolicyAdmin(path,request,env,ingress) {
  const base = '/v1/admin/storage/policies';
  if (path !== base && !path.startsWith(base + '/')) return null;
  const admin = await requireBillingAdmin(request,env,ingress,'storage:admin');
  if (admin instanceof Response) return admin;
  const url = new URL(request.url);
  const tail = path.slice(base.length + 1);
  try {
    if (request.method === 'GET') {
      const app = url.searchParams.get('app_id');
      if (!isAppId(app)) return apiError('invalid_storage_app',400);
      const history = /^([A-Za-z0-9_.-]+)\/versions$/.exec(tail);
      const { results } = history
        ? await env.DB.prepare(`SELECT policy_json,updated_by,updated_at FROM storage_policy_versions WHERE app_id=? AND policy_id=?
          ORDER BY version DESC LIMIT 100`).bind(app,history[1]).all()
        : await env.DB.prepare(`SELECT v.policy_json,v.updated_by,v.updated_at FROM storage_policy_versions v WHERE app_id=?
          AND v.version=(SELECT MAX(version) FROM storage_policy_versions WHERE app_id=v.app_id AND policy_id=v.policy_id)
          ORDER BY policy_id LIMIT 100`).bind(app).all();
      return json({ items:results.map(({policy_json,...row}) => ({...row,policy:JSON.parse(policy_json)})) });
    }
    if ((request.method !== 'POST' || tail) && (request.method !== 'PATCH' || !isAppId(tail))) return apiError('method_not_allowed',405);
    const body = await readJsonBody(request,8192);
    const expected = body?.expected_version;
    const policy = parseStoragePolicy({...body?.policy,policy_version:expected+1});
    if (!policy || !storageInteger(expected,0,Number.MAX_SAFE_INTEGER-1) || (tail && tail !== policy.policy_id)
        || (request.method === 'POST' && expected !== 0)) return apiError('invalid_storage_policy',400);
    const saved = await env.DB.prepare(`INSERT INTO storage_policy_versions(app_id,policy_id,version,policy_json,updated_by)
      SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM registered_apps WHERE app_id=?)
        AND COALESCE((SELECT MAX(version) FROM storage_policy_versions WHERE app_id=? AND policy_id=?),0)=?
      ON CONFLICT DO NOTHING RETURNING version`).bind(policy.app_id,policy.policy_id,policy.policy_version,JSON.stringify(policy),
      admin.userUuid,policy.app_id,policy.app_id,policy.policy_id,expected).first();
    return saved ? json(policy) : apiError('policy_version_conflict',409);
  } catch { return apiError('storage_policy_unavailable',503); }
}

export async function storageOperationsAdmin(path,request,env,ingress) {
  const check = path === '/v1/admin/storage/integration-check';
  const usage = path === '/v1/admin/storage/usage';
  const reservations = path === '/v1/admin/storage/reservations';
  const reconciliation = path === '/v1/admin/storage/reconciliation';
  const replay = path === '/v1/storage/reconcile';
  if (!check && !usage && !reservations && !reconciliation && !replay) return null;
  if (request.method !== (replay ? 'POST' : 'GET')) return apiError('method_not_allowed',405);
  const admin = await requireBillingAdmin(request,env,ingress,'storage:admin');
  if (admin instanceof Response) return admin;
  try {
    const params=new URL(request.url).searchParams;
    const app=params.get('app_id');
    if (app!==null && !isAppId(app)) return apiError('invalid_storage_app',400);
    if (check) {
      if (!app) return apiError('invalid_storage_app',400);
      const registration=await readStorageRegistry(env.DB,app);
      return json({app_id:app,registration,checked_at:Math.floor(Date.now()/1000)});
    }
    if (usage) {
      const {results}=await env.DB.prepare(`SELECT app_id,SUM(bytes) AS used_bytes,MAX(observed_at) AS last_observed_at
        FROM storage_allocation_projection WHERE (? IS NULL OR app_id=?) GROUP BY app_id ORDER BY app_id LIMIT 100`)
        .bind(app,app).all();
      return json({items:results,physical:{state:'unknown',observed_at:null}});
    }
    const user=replay ? (await readJsonBody(request,2048))?.user_uuid : params.get('user_uuid');
    if (!isAppId(user) || user==='admin') return apiError('invalid_subject',400);
    if (reservations) return userQuotaCall(env,user,'storage-meter-admin-reservations',{app});
    const projection = await env.DB.prepare('SELECT reconcile_at,updated_at FROM quota_projection_subjects WHERE user_uuid=?')
      .bind(user).first();
    if (!projection) return apiError('storage_subject_not_tracked',404);
    if (replay) return json({projected:await projectQuota(env,user),checked_at:Math.floor(Date.now()/1000)});
    const pending=await userQuotaCall(env,user,'storage-meter-admin-reservations',{app});
    if (!pending.ok) return pending;
    const {items}=await pending.json();
    return json({checkpoint:projection,expired_reservations:items.filter(item=>item.state==='expired'),
      physical:{state:'unknown',observed_at:null}});
  } catch { return apiError('storage_admin_unavailable',503); }
}
