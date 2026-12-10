import { parseStoragePolicy, storageIdentifier,storageInteger } from '../packages/shared-types/src/storage.ts';
import { apiError,noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { notificationFeed, markNotificationRead } from './notifications.mjs';
import { usageAnalytics } from './usage-analytics.mjs';
import { appPricingInternal } from './product-lifecycle.mjs';
import { internalRiskReview, internalRiskModels } from './ai/gateway.mjs';

export const registryBindingHost='billing-registry.internal';
const encoder=new TextEncoder();
const hash=value=>crypto.subtle.digest('SHA-256',encoder.encode(value)).then(buffer=>new Uint8Array(buffer));
const respond=value=>Response.json(value,{headers:noStore});

export function readStorageRegistry(db,appId) {
  return db.prepare(`SELECT r.app_id,r.status,r.registry_version,r.storage_policy_id,r.storage_protocol_version,
    r.storage_enabled,MAX(p.version) AS policy_version FROM registered_apps r LEFT JOIN storage_policy_versions p
    ON p.app_id=r.app_id AND p.policy_id=r.storage_policy_id WHERE r.app_id=? GROUP BY r.app_id`).bind(appId).first();
}

async function appVersionCommand(request,env) {
  const value=await readJsonBody(request,8192);
  if (!value || typeof value.app_id!=='string' || !storageIdentifier.test(value.app_id) || value.app_id==='billing'
      || !/^[a-f0-9-]{36}$/.test(value.operation_id ?? '') || !storageInteger(value.revision,1,Number.MAX_SAFE_INTEGER)
      || !['free','lifetime','subscription','restricted'].includes(value.access_model)
      || typeof value.app_name!=='string' || value.app_name.length<1 || value.app_name.length>120
      || !Array.isArray(value.resource_meters) || value.resource_meters.some(m=>!['ai','storage','agent','compute','items','custom'].includes(m))
      || typeof value.has_custom_products!=='boolean' || (value.policy_id!==null && (typeof value.policy_id!=='string' || !storageIdentifier.test(value.policy_id)))) {
    return apiError('invalid_app_registry',400);
  }
  const db=env.DB;
  const {app_id:app,operation_id:operation,revision,access_model:model,policy_id:policy}=value;
  const config=JSON.stringify(value);
  const read=()=>db.prepare('SELECT config_json,revision FROM billing_app_version_commands WHERE operation_id=?').bind(operation).first();
  const same=row=>row.config_json===config ? respond({operation_id:operation,applied_revision:row.revision}) : apiError('registry_version_conflict',409);
  const existing=await read();
  if (existing) return same(existing);
  const lifetimeProductId=model==='lifetime'
    ? 'lifetime_'+btoa(String.fromCharCode(...await hash(app))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
    : null;
  if (policy) {
    const record=await db.prepare(`SELECT policy_json FROM storage_policy_versions WHERE app_id=? AND policy_id=?
      ORDER BY version DESC LIMIT 1`).bind(app,policy).first();
    const storage=record ? parseStoragePolicy(JSON.parse(record.policy_json)) : null;
    if (!storage || !storage.enabled || storage.app_id!==app || storage.policy_id!==policy) {
      if (revision===1) {
        // Creating an inactive row lets Billing configure the policy for an App
        // that has never used Billing. It exposes no user access or sale.
        await db.prepare(`INSERT INTO registered_apps(app_id,registry_version,access_model,status)
          VALUES (?,0,?,'paused') ON CONFLICT(app_id) DO NOTHING`).bind(app,model).run();
      }
      // Remember which policy the registration waits for: Billing → Storage offers this App and its Create policy action.
      await db.prepare('UPDATE registered_apps SET pending_storage_policy_id=? WHERE app_id=?').bind(policy,app).run();
      return apiError('storage_policy_required',409);
    }
  }
  try {
    await db.batch([
      db.prepare(`INSERT INTO registered_apps(app_id,registry_version,access_model,status,storage_policy_id,storage_enabled,storage_protocol_version,registry_operation_id)
        SELECT ?,?,?,'active',?,?,?,? WHERE ?=1 OR EXISTS(SELECT 1 FROM registered_apps WHERE app_id=?)
        ON CONFLICT(app_id) DO UPDATE SET registry_version=excluded.registry_version,
        status=CASE WHEN registered_apps.registry_version=0 THEN 'active' ELSE registered_apps.status END,
        access_model=excluded.access_model,storage_policy_id=excluded.storage_policy_id,storage_enabled=excluded.storage_enabled,pending_storage_policy_id=NULL,
        storage_protocol_version=excluded.storage_protocol_version,registry_operation_id=excluded.registry_operation_id
        WHERE registered_apps.registry_version=excluded.registry_version-1`)
        .bind(app,revision,model,policy,Number(Boolean(policy)),policy?1:null,operation,revision,app),
      db.prepare(`INSERT INTO billing_app_version_commands(operation_id,app_id,revision,config_json)
        SELECT ?,?,?,? FROM registered_apps WHERE app_id=? AND registry_version=? AND registry_operation_id=?`)
        .bind(operation,app,revision,config,app,revision,operation),
      ...[['lifetime',model==='lifetime'],['custom',value.has_custom_products]].map(([kind,enabled])=>db.prepare(
        `INSERT INTO app_catalog_configuration_tasks(app_id,task_type,revision,state)
         SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM billing_app_version_commands WHERE operation_id=?)
         ON CONFLICT(app_id,task_type) DO UPDATE SET revision=excluded.revision,state=excluded.state,updated_at=unixepoch()`
      // App-specific products are sold outside Billing (owner decision), so they never become a Billing task.
      ).bind(app,kind,revision,enabled && kind==='lifetime'?'configuration_required':'retired',operation)),
      ...(model==='lifetime' ? [db.prepare(`INSERT INTO products(product_id,app_id,name,kind,generation,state)
        SELECT ?,?,?,'lifetime_access',1,'draft' WHERE EXISTS (SELECT 1 FROM billing_app_version_commands WHERE operation_id=?)
          AND NOT EXISTS (SELECT 1 FROM products WHERE app_id=? AND kind='lifetime_access')
        ON CONFLICT DO NOTHING`).bind(lifetimeProductId,app,value.app_name,operation,app)] : []),
    ]);
  } catch {
    const raced=await read();
    if (raced) return same(raced);
    return apiError('registry_version_conflict',409);
  }
  const written=await read();
  return written ? same(written) : apiError('registry_version_conflict',409);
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
    if (path==='/v1/internal/account-notifications' && ['GET','POST'].includes(request.method)) {
      const uuid=request.headers.get('x-aryuki-account-subject');
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(uuid ?? '')) return apiError('invalid_subject',400);
      if (request.method==='POST') return await markNotificationRead(request,env,uuid,uuid==='admin');
      return await notificationFeed(env,uuid,uuid==='admin',new URL(request.url).searchParams.get('summary')==='1');
    }
    if (path==='/v1/internal/ai/models' && request.method==='GET') return await internalRiskModels(env);
    if (path==='/v1/internal/ai/risk-review' && request.method==='POST') return await internalRiskReview(env,await readJsonBody(request,16384));
    if (path==='/v1/internal/apps/apply-version' && request.method==='POST') return await appVersionCommand(request,env);
    if (path==='/v1/internal/apps/pricing' && request.method==='POST') {
      const result=await appPricingInternal(env,await readJsonBody(request,2048));
      return result.error ? apiError(result.error,result.status) : respond(result);
    }
    if (path==='/v1/internal/apps/usage-analytics' && request.method==='POST') return await usageAnalytics(env,await readJsonBody(request,2048));
    if (path==='/v1/internal/apps/impact' && request.method==='POST') {
      const input=await readJsonBody(request,2048);
      if (typeof input?.app_id!=='string' || !storageIdentifier.test(input.app_id)) return apiError('invalid_app_registry',400);
      const app=input.app_id;
      const row=await env.DB.prepare(`SELECT
        COALESCE((SELECT registry_version FROM registered_apps WHERE app_id=?),0) AS registry_version,
        (SELECT count(*) FROM app_entitlements WHERE app_id=? AND permanent=1 AND revoked_at IS NULL) AS permanent_entitlements,
        (SELECT count(*) FROM products WHERE app_id=?) AS products,
        (SELECT count(*) FROM orders WHERE product_id IN (SELECT product_id FROM products WHERE app_id=?)) AS orders,
        (SELECT COALESCE(sum(bytes),0) FROM storage_allocation_projection WHERE app_id=?) AS storage_bytes`)
        .bind(app,app,app,app,app).first();
      return respond(row);
    }
    if (path==='/v1/internal/apps/access' && request.method==='POST') {
      const input=await readJsonBody(request,2048);
      if (typeof input?.app_id!=='string' || !storageIdentifier.test(input.app_id)
          || typeof input.user_uuid!=='string' || !input.user_uuid || input.user_uuid.length>128
          || !storageInteger(input.revision,1,Number.MAX_SAFE_INTEGER)) return apiError('invalid_app_registry',400);
      const row=await env.DB.prepare(`SELECT 1 AS allowed FROM registered_apps a JOIN billing_app_version_commands v
        ON v.app_id=a.app_id AND v.revision=?
        WHERE a.app_id=? AND a.status='active'
          AND (json_extract(v.config_json,'$.access_model')='free' OR EXISTS(SELECT 1 FROM app_entitlements e WHERE e.app_id=a.app_id
            AND e.user_uuid=? AND e.revoked_at IS NULL AND (e.permanent=1 OR e.valid_until>unixepoch()
              OR (json_extract(v.config_json,'$.access_model')='restricted' AND e.valid_until IS NULL))))`)
        .bind(input.revision,input.app_id,input.user_uuid).first();
      return respond({allowed:row?.allowed===1});
    }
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
      WHERE app_id=? AND registry_operation_id IS NULL
        AND (registry_version<? OR (registry_version=? AND storage_policy_id IS NULL)) RETURNING registry_version`)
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
