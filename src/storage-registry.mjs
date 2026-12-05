import { storageIdentifier,storageInteger } from '../packages/shared-types/src/storage.ts';
import { apiError,noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';

export const registryBindingHost='billing-registry.internal';
const encoder=new TextEncoder();
const hash=value=>crypto.subtle.digest('SHA-256',encoder.encode(value)).then(buffer=>new Uint8Array(buffer));
const respond=value=>Response.json(value,{headers:noStore});

export function readStorageRegistry(db,appId) {
  return db.prepare(`SELECT r.app_id,r.status,r.registry_version,r.storage_policy_id,r.storage_protocol_version,
    r.storage_enabled,MAX(p.version) AS policy_version FROM registered_apps r LEFT JOIN storage_policy_versions p
    ON p.app_id=r.app_id AND p.policy_id=r.storage_policy_id WHERE r.app_id=? GROUP BY r.app_id`).bind(appId).first();
}

export async function storageRegistry(request,env) {
  const token=env.AUTH_REGISTRY_SYNC_TOKEN;
  const auth=request.headers.get('authorization') ?? '';
  if (typeof token!=='string' || token.length<32 || auth.length>512) return apiError('not_found',404);
  const [a,b]=await Promise.all([hash(auth),hash('Bearer '+token)]);
  if (a.reduce((difference,byte,i)=>difference | (byte^b[i]),0)!==0) return apiError('not_found',404);
  const path=new URL(request.url).pathname;
  const status=/^\/v1\/internal\/apps\/([A-Za-z0-9_.-]+)\/catalog-status$/.exec(path);
  try {
    if (status && request.method==='GET') {
      const row=await readStorageRegistry(env.DB,status[1]);
      return row ? respond(row) : apiError('app_not_found',404);
    }
    if (path!=='/v1/internal/apps/sync' || request.method!=='POST') return apiError('not_found',404);
    const input=await readJsonBody(request,2048);
    if (!input || typeof input.app_id!=='string' || !storageIdentifier.test(input.app_id)
        || typeof input.policy_id!=='string' || !storageIdentifier.test(input.policy_id)
        || !storageInteger(input.registry_version,1,Number.MAX_SAFE_INTEGER)
        || input.protocol_version!==1 || ![0,1].includes(input.enabled)) return apiError('invalid_app_registry',400);
    const {app_id,registry_version,policy_id,protocol_version,enabled}=input;
    const updated=await env.DB.prepare(`UPDATE registered_apps SET registry_version=?,storage_policy_id=?,storage_protocol_version=?,storage_enabled=?
      WHERE app_id=? AND (registry_version<? OR (registry_version=? AND storage_policy_id IS NULL)) RETURNING registry_version`)
      .bind(registry_version,policy_id,protocol_version,enabled,app_id,registry_version,registry_version).first();
    if (updated) return respond({applied_version:updated.registry_version});
    const current=await env.DB.prepare(`SELECT registry_version,storage_policy_id,storage_enabled,storage_protocol_version
      FROM registered_apps WHERE app_id=?`).bind(app_id).first();
    if (!current) return apiError('app_not_found',404);
    if (current.registry_version>registry_version || (current.registry_version===registry_version && current.storage_policy_id===policy_id
        && current.storage_protocol_version===protocol_version && current.storage_enabled===enabled)) return respond({applied_version:current.registry_version});
    return apiError('registry_version_conflict',409);
  } catch { return apiError('storage_registry_unavailable',503); }
}
