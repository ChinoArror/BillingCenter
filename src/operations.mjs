// Reset cards, generic meters, composite gifts and the Billing administration APIs that back
// the AdminDash (users, orders, gifts, reset cards, meters, models, audit, reconciliation, health).
import { accountPrincipal, apiError, billingAdminScopes, noStore, validWriteOrigin } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { userQuotaCall } from './quota/user-quota.mjs';
import { allowanceAssignment } from './ai-allowance.mjs';
import { trackQuotaSubject, projectQuota } from './quota/project.mjs';
import { storageLimit } from './storage-control.mjs';
import { createGift, fulfillGift, normalizeComponents, readGift } from './gifts.mjs';
import { listTemplates, saveTemplate, sendGift, setTemplateState } from './gift-library.mjs';
import { previewRevocation, revokeGift } from './gift-revoke.mjs';
import { giftCodesAdmin } from './gift-codes.mjs';
import { giftRulesAdmin } from './gift-rules.mjs';
import { customProductsAdmin } from './gift-products.mjs';
import { creditTopupAdmin } from './credit-topup.mjs';
import { storageOverageAdmin, storageOverageCounts } from './storage-overage.mjs';

const json = (value, status = 200) => Response.json(value, { status, headers: noStore });
const uuidPattern = /^[A-Za-z0-9_-]{1,100}$/;
const appPattern = /^[A-Za-z0-9_-]{1,96}$/;
const meterPattern = /^[a-z][a-z0-9_-]{0,63}$/;
const opPattern = /^[A-Za-z0-9_.:-]{8,160}$/;
const epoch = () => Math.floor(Date.now() / 1000);
const validReason = value => typeof value === 'string' && value.trim().length >= 3 && value.length <= 300;

async function forward(response) {
  const body = await response.text();
  return new Response(body, { status: response.status, headers: { ...noStore, 'content-type': 'application/json' } });
}

async function audit(env, actor, action, subject, target, reason, detail) {
  await env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), actor, action, subject ?? null, target ?? null, reason ?? null, detail ? JSON.stringify(detail) : null).run();
}

// High-risk commercial writes (prices) need a sign-in within the last five minutes (step-up), as refunds and role grants do.
export function requireRecentLogin(principal, maxAge = 300) {
  const age = Math.floor(Date.now() / 1000) - principal.authenticatedAt;
  return !Number.isSafeInteger(principal.authenticatedAt) || age < 0 || age > maxAge ? apiError('recent_login_required', 403) : null;
}

export async function requireScope(request, env, ingress, scope) {
  if (request.method !== 'GET' && !validWriteOrigin(request, ingress)) return apiError('invalid_origin', 403);
  const principal = await accountPrincipal(request, env, ingress);
  if (principal instanceof Response) return principal;
  const scopes = await billingAdminScopes(env, principal.userUuid);
  if (!scopes.includes(scope) && !scopes.includes('owner')) return apiError('billing_admin_required', 403);
  return { ...principal, scopes };
}

// ---------------------------------------------------------------------------------------------
// App service authentication (SubApp BFF forwards the user token and its own service credential).
export async function authorizedApp(request, env, appId, requiredScope) {
  const authorization = request.headers.get('authorization') ?? '';
  const service = request.headers.get('x-aryuki-service-authorization') ?? '';
  if (!/^Bearer [A-Za-z0-9._~-]{1,4096}$/.test(authorization) || !/^Bearer [A-Za-z0-9._~-]{24,512}$/.test(service)) {
    return apiError('authentication_required', 401);
  }
  if (!env.AUTH_SERVER_ORIGIN) return apiError('meter_auth_unavailable', 503);
  const upstream = new Request(new URL('/v2/auth/introspect', env.AUTH_SERVER_ORIGIN), {
    method: 'POST', headers: { authorization, 'x-aryuki-service-authorization': service, 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: appId, ...(requiredScope ? { required_scope: requiredScope } : {}) }),
    redirect: 'manual', signal: AbortSignal.timeout(6000),
  });
  if (new URL(upstream.url).protocol !== 'https:') return apiError('meter_auth_unavailable', 503);
  const response = await (env.AUTH_SERVICE ? env.AUTH_SERVICE.fetch(upstream) : fetch(upstream));
  if (response.status === 401) return apiError('authentication_required', 401);
  if (response.status === 403) return apiError('app_access_denied', 403);
  if (!response.ok) return apiError('meter_auth_unavailable', 503);
  const result = await response.json();
  // The Owner account ('admin') can use App meters like any person; its limits come from Billing settings.
  if (result.active !== true || result.client_id !== appId || typeof result.sub !== 'string' || !result.sub) {
    return apiError('app_access_denied', 403);
  }
  return { userUuid: result.sub };
}

async function activeMeters(env, appId) {
  const { results } = await env.DB.prepare(`SELECT m.app_id,m.meter_code,m.display_name,m.unit,m.meter_kind,m.included_quantity,
    m.reservation_ttl_seconds,m.version FROM resource_meters m JOIN registered_apps a ON a.app_id=m.app_id AND a.status='active'
    WHERE m.state='active' AND (? IS NULL OR m.app_id=?) ORDER BY m.app_id,m.meter_code LIMIT 200`).bind(appId ?? null, appId ?? null).all();
  return results;
}

export async function meterSummary(env, userUuid, appId) {
  const definitions = await activeMeters(env, appId);
  if (!definitions.length) return [];
  const response = await userQuotaCall(env, userUuid, 'meter-summary', {
    definitions: definitions.map(item => ({ app: item.app_id, meter: item.meter_code, included: item.included_quantity })),
  });
  if (!response.ok) throw new Error('Meter summary unavailable');
  const { items } = await response.json();
  return items.map(item => {
    const definition = definitions.find(row => row.app_id === item.app_id && row.meter_code === item.meter_code);
    return { ...item, display_name: definition.display_name, unit: definition.unit, meter_kind: definition.meter_kind };
  });
}

// POST /v1/meters/{reserve,commit,release}, GET /v1/meters/balance
export async function meterRoute(path, request, env) {
  const command = /^\/v1\/meters\/(reserve|commit|release)$/.exec(path)?.[1];
  if (!command && path !== '/v1/meters/balance') return null;
  if (request.method !== (command ? 'POST' : 'GET')) return apiError('method_not_allowed', 405);
  if (env.RELEASE_MODE === 'bootstrap' || !env.USER_QUOTA) return apiError('meters_unavailable', 503);
  try {
    const body = command ? await readJsonBody(request, 4096) : null;
    const params = new URL(request.url).searchParams;
    const appId = command ? body?.app_id : params.get('app_id');
    const meterCode = command ? body?.meter_code : params.get('meter_code');
    if (typeof appId !== 'string' || !appPattern.test(appId) || typeof meterCode !== 'string' || !meterPattern.test(meterCode)) {
      return apiError('invalid_meter', 400);
    }
    const principal = await authorizedApp(request, env, appId, 'meter:report');
    if (principal instanceof Response) return principal;
    const definition = (await activeMeters(env, appId)).find(item => item.meter_code === meterCode);
    if (!definition) return apiError('meter_not_found', 404);
    const { userUuid } = principal;
    if (!command) {
      const [item] = (await meterSummary(env, userUuid, appId)).filter(row => row.meter_code === meterCode);
      return json({ app_id: appId, meter_code: meterCode, unit: definition.unit, available: item.available, used: item.used,
        reserved: item.reserved, limit: item.limit });
    }
    const operation = body.operation_id;
    if (typeof operation !== 'string' || !opPattern.test(operation) || operation !== request.headers.get('idempotency-key')) {
      return apiError('invalid_operation', 400);
    }
    await trackQuotaSubject(env, userUuid);
    const base = { app: appId, meter: meterCode, operation_id: operation };
    if (command === 'reserve') return forward(await userQuotaCall(env, userUuid, 'meter-reserve', { ...base, quantity: body.quantity,
      included: definition.included_quantity, ttl_seconds: definition.reservation_ttl_seconds, meter_kind: definition.meter_kind,
      business_object: body.business_object ?? null }));
    if (command === 'commit') return forward(await userQuotaCall(env, userUuid, 'meter-commit', { ...base, actual: body.actual_quantity }));
    return forward(await userQuotaCall(env, userUuid, 'meter-release', { ...base, reason: body.reason }));
  } catch { return apiError('meters_unavailable', 503); }
}

// POST /v1/resets/redeem — SubApp SDK path (App service + user token).
export async function resetRoute(path, request, env) {
  if (path !== '/v1/resets/redeem') return null;
  if (request.method !== 'POST') return apiError('method_not_allowed', 405);
  if (!env.USER_QUOTA) return apiError('resets_unavailable', 503);
  try {
    const body = await readJsonBody(request, 2048);
    if (typeof body?.app_id !== 'string' || !appPattern.test(body.app_id)) return apiError('invalid_reset_redemption', 400);
    const principal = await authorizedApp(request, env, body.app_id);
    if (principal instanceof Response) return principal;
    if (typeof body.operation_id !== 'string' || !opPattern.test(body.operation_id) || body.operation_id !== request.headers.get('idempotency-key')) {
      return apiError('invalid_operation', 400);
    }
    return await redeemCard(env, principal.userUuid, body.card_id, body.operation_id);
  } catch { return apiError('resets_unavailable', 503); }
}

async function redeemCard(env, userUuid, cardId, operationId) {
  if (typeof cardId !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(cardId)) return apiError('invalid_reset_redemption', 400);
  await trackQuotaSubject(env, userUuid);
  const response = await userQuotaCall(env, userUuid, 'reset-redeem', { card_id: cardId, operation_id: operationId });
  if (response.ok) { try { await projectQuota(env, userUuid); } catch { /* Cron catches up. */ } }
  return forward(response);
}

// /v1/me/reset-cards, /v1/me/reset-cards/redeem, /v1/me/meters — browser session.
export async function personalOperations(path, request, env, ingress) {
  const known = { '/v1/me/reset-cards': 'GET', '/v1/me/reset-cards/redeem': 'POST', '/v1/me/meters': 'GET' };
  if (!known[path]) return null;
  if (request.method !== known[path]) return apiError('method_not_allowed', 405);
  if (request.method !== 'GET' && !validWriteOrigin(request, ingress)) return apiError('invalid_origin', 403);
  const principal = await accountPrincipal(request, env, ingress, { allowBearer: request.method === 'GET' });
  if (principal instanceof Response) return principal;
  if (principal.userUuid === 'admin') return apiError('personal_account_required', 403);
  try {
    if (path === '/v1/me/meters') return json({ items: await meterSummary(env, principal.userUuid) });
    if (path === '/v1/me/reset-cards') return forward(await userQuotaCall(env, principal.userUuid, 'reset-list', {}));
    const body = await readJsonBody(request, 2048);
    const operation = request.headers.get('idempotency-key');
    if (typeof operation !== 'string' || !opPattern.test(operation)) return apiError('invalid_operation', 400);
    return await redeemCard(env, principal.userUuid, body?.card_id, operation);
  } catch { return apiError('account_data_unavailable', 503); }
}

// ---------------------------------------------------------------------------------------------
// Administration APIs.
async function userSummary(env, userUuid) {
  const [entitlements, orders, gifts, cards, ledger, storage, refunds] = await Promise.all([
    env.DB.prepare(`SELECT entitlement_id,app_id,source,permanent,valid_until,revoked_at FROM app_entitlements
      WHERE user_uuid=? ORDER BY app_id LIMIT 200`).bind(userUuid).all(),
    env.DB.prepare(`SELECT order_id,app_id,product_id,currency,unit_amount,checkout_state,payment_status,fulfillment_status,created_at
      FROM orders WHERE user_uuid=? ORDER BY created_at DESC LIMIT 50`).bind(userUuid).all(),
    env.DB.prepare(`SELECT gift_id,source,state,reason,operator,created_at FROM admin_gifts WHERE target_uuid=? ORDER BY created_at DESC LIMIT 50`)
      .bind(userUuid).all(),
    env.DB.prepare(`SELECT card_id,kind,state,source,expires_at,issued_at FROM reset_card_projection WHERE user_uuid=?
      ORDER BY issued_at DESC LIMIT 100`).bind(userUuid).all(),
    env.DB.prepare(`SELECT app_id,meter_code,operation,quantity,occurred_at FROM meter_ledger_projection WHERE user_uuid=?
      ORDER BY occurred_at DESC LIMIT 50`).bind(userUuid).all(),
    env.DB.prepare(`SELECT grant_id,bytes,expires_at,revoked_at FROM storage_capacity_grants WHERE user_uuid=? ORDER BY grant_id LIMIT 50`)
      .bind(userUuid).all(),
    env.DB.prepare(`SELECT count(*) AS count FROM stripe_refunds r JOIN orders o ON o.order_id=r.order_id WHERE o.user_uuid=?`)
      .bind(userUuid).first().catch(() => ({ count: 0 })),
  ]);
  let usage = null;
  try {
    const response = await userQuotaCall(env, userUuid, 'snapshot', { storage_limit_bytes: await storageLimit(env, userUuid) });
    if (response.ok) usage = await response.json();
  } catch { usage = null; }
  const ai_allowance = await allowanceAssignment(env, userUuid);
  return { user_uuid: userUuid, usage, ai_allowance, entitlements: entitlements.results, orders: orders.results, gifts: gifts.results,
    reset_cards: cards.results, meter_ledger: ledger.results, storage_grants: storage.results, refund_count: refunds?.count ?? 0 };
}

async function listGifts(env, params) {
  const target = params.get('user_uuid');
  if (target !== null && !uuidPattern.test(target)) return apiError('invalid_user', 400);
  const { results } = await env.DB.prepare(`SELECT g.gift_id,g.target_uuid,g.operator,g.reason,g.source,g.state,g.created_at,g.send_id,g.template_version,g.revoked_at,g.origin_ref,
      (SELECT name FROM gift_templates t WHERE t.template_id=g.template_id) AS template_name,
      (SELECT recipient_count FROM gift_sends s WHERE s.send_id=g.send_id) AS send_size,
      (SELECT group_concat(kind) FROM admin_gift_components c WHERE c.gift_id=g.gift_id) AS kinds
    FROM admin_gifts g WHERE (? IS NULL OR g.target_uuid=?) ORDER BY g.created_at DESC LIMIT 100`).bind(target, target).all();
  return json({ items: results.map(row => ({ ...row, kinds: row.kinds ? row.kinds.split(',') : [] })) });
}

async function submitGift(env, principal, body, overrideComponents) {
  const now = epoch();
  const target = body?.user_uuid;
  if (typeof target !== 'string' || !uuidPattern.test(target) || target === 'admin') return apiError('invalid_user', 400);
  if (!validReason(body.reason)) return apiError('reason_required', 400);
  if (typeof body.command_key !== 'string' || !opPattern.test(body.command_key)) return apiError('invalid_command_key', 400);
  const normalized = await normalizeComponents(env, overrideComponents ?? body.components, now);
  if (normalized.error) return apiError(normalized.error, 400);
  if (body.preview === true) return json({ preview: true, user_uuid: target, components: normalized.components });
  const created = await createGift(env, { commandKey: body.command_key, targetUuid: target, operator: principal.userUuid,
    reason: body.reason.trim(), components: normalized.components });
  if (created.conflict) return apiError('idempotency_conflict', 409);
  const gift = await fulfillGift(env, created.giftId);
  return json({ ...gift, duplicate: created.duplicate }, created.duplicate ? 200 : 201);
}

async function meterDefinitions(request, env, principal) {
  if (request.method === 'GET') {
    const { results } = await env.DB.prepare(`SELECT app_id,meter_code,version,display_name,unit,meter_kind,included_quantity,
      reservation_ttl_seconds,state,updated_by,updated_at FROM resource_meters ORDER BY app_id,meter_code LIMIT 500`).bind().all();
    return json({ items: results });
  }
  const body = await readJsonBody(request, 4096);
  const valid = body && typeof body.app_id === 'string' && appPattern.test(body.app_id) && typeof body.meter_code === 'string'
    && meterPattern.test(body.meter_code) && typeof body.display_name === 'string' && body.display_name.trim().length >= 1
    && body.display_name.length <= 80 && typeof body.unit === 'string' && /^[A-Za-z][A-Za-z0-9 _-]{0,31}$/.test(body.unit)
    && ['consumable','capacity'].includes(body.meter_kind) && Number.isSafeInteger(body.included_quantity)
    && body.included_quantity >= 0 && body.included_quantity <= 1_000_000_000_000 && Number.isSafeInteger(body.reservation_ttl_seconds)
    && body.reservation_ttl_seconds >= 60 && body.reservation_ttl_seconds <= 86400 && ['active','paused','retired'].includes(body.state)
    && validReason(body.reason);
  if (!valid) return apiError('invalid_meter_definition', 400);
  const app = await env.DB.prepare('SELECT app_id FROM registered_apps WHERE app_id=? AND app_id <> ?').bind(body.app_id, 'billing').first();
  if (!app) return apiError('app_not_registered', 404);
  const current = await env.DB.prepare('SELECT version,meter_kind FROM resource_meters WHERE app_id=? AND meter_code=?')
    .bind(body.app_id, body.meter_code).first();
  if (current && current.meter_kind !== body.meter_kind) return apiError('meter_kind_immutable', 409);
  if (current && body.expected_version !== current.version) return apiError('meter_version_conflict', 409);
  const version = (current?.version ?? 0) + 1;
  const definition = { display_name: body.display_name.trim(), unit: body.unit, meter_kind: body.meter_kind,
    included_quantity: body.included_quantity, reservation_ttl_seconds: body.reservation_ttl_seconds, state: body.state };
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO resource_meters (app_id,meter_code,version,display_name,unit,meter_kind,included_quantity,
      reservation_ttl_seconds,state,updated_by,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,unixepoch())
      ON CONFLICT(app_id,meter_code) DO UPDATE SET version=excluded.version,display_name=excluded.display_name,unit=excluded.unit,
      included_quantity=excluded.included_quantity,reservation_ttl_seconds=excluded.reservation_ttl_seconds,state=excluded.state,
      updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
      .bind(body.app_id, body.meter_code, version, definition.display_name, definition.unit, definition.meter_kind,
        definition.included_quantity, definition.reservation_ttl_seconds, definition.state, principal.userUuid),
    env.DB.prepare('INSERT INTO resource_meter_versions (app_id,meter_code,version,definition_json) VALUES (?,?,?,?)')
      .bind(body.app_id, body.meter_code, version, JSON.stringify(definition)),
    env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), principal.userUuid, 'meter.define', body.app_id, body.meter_code, body.reason.trim(), JSON.stringify({ version, ...definition })),
  ]);
  return json({ app_id: body.app_id, meter_code: body.meter_code, version, ...definition }, current ? 200 : 201);
}

async function models(request, env, principal) {
  if (request.method === 'GET') {
    const [list, limits] = await Promise.all([
      env.DB.prepare(`SELECT model_code,label,project_code,provider_model,max_input_bytes,max_output_tokens,reserve_units,enabled
        FROM ai_models ORDER BY model_code`).bind().all(),
      env.DB.prepare('SELECT project_code,provider_model,rate_rpm,rate_tpm,rate_rpd FROM ai_provider_limits ORDER BY project_code,provider_model').bind().all(),
    ]);
    return json({ items: list.results, provider_limits: limits.results, gateway_enabled: env.AI_GATEWAY_ENABLED === 'true' });
  }
  const body = await readJsonBody(request, 2048);
  if (!body || typeof body.model_code !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(body.model_code)
      || typeof body.enabled !== 'boolean' || !validReason(body.reason)) return apiError('invalid_model_update', 400);
  const result = await env.DB.prepare('UPDATE ai_models SET enabled=? WHERE model_code=?').bind(Number(body.enabled), body.model_code).run();
  if (!Number(result.meta?.changes || 0)) return apiError('model_not_found', 404);
  await audit(env, principal.userUuid, body.enabled ? 'model.enable' : 'model.disable', null, body.model_code, body.reason.trim());
  return json({ model_code: body.model_code, enabled: body.enabled });
}

async function auditFeed(env, params) {
  const before = params.has('before') ? Number(params.get('before')) : 8_000_000_000;
  if (!Number.isSafeInteger(before)) return apiError('invalid_cursor', 400);
  const { results } = await env.DB.prepare(`SELECT * FROM (
      SELECT id,actor,action,subject,target,reason,recorded_at FROM billing_admin_audit
      UNION ALL SELECT id,actor,'access.'||action,subject,scope,reason,recorded_at FROM billing_role_audit
    ) WHERE recorded_at < ? ORDER BY recorded_at DESC, id LIMIT 101`).bind(before).all();
  const items = results.slice(0, 100);
  return json({ items, next_before: results.length > 100 ? items.at(-1).recorded_at : null });
}

async function count(env, sql, ...args) {
  try { return (await env.DB.prepare(sql).bind(...args).first())?.count ?? 0; }
  catch { return null; }
}

async function reconciliation(env) {
  const now = epoch();
  const checks = {
    checkout_unknown: await count(env, "SELECT count(*) AS count FROM orders WHERE checkout_state IN ('unknown','dispatching')"),
    checkout_open_stale: await count(env, "SELECT count(*) AS count FROM orders WHERE checkout_state='open' AND updated_at < ?", now - 86400),
    paid_unfulfilled: await count(env, "SELECT count(*) AS count FROM orders WHERE payment_status='paid' AND fulfillment_status<>'fulfilled'"),
    stripe_events_retrying: await count(env, "SELECT count(*) AS count FROM stripe_events WHERE status IN ('pending','processing') AND attempts>0"),
    stripe_events_failed: await count(env, "SELECT count(*) AS count FROM stripe_events WHERE status='failed'"),
    refund_commands_open: await count(env, "SELECT count(*) AS count FROM admin_refund_requests WHERE status<>'confirmed'"),
    gifts_incomplete: await count(env, "SELECT count(*) AS count FROM admin_gifts WHERE state<>'fulfilled'"),
    gift_codes_undelivered: await count(env, "SELECT count(*) AS count FROM gift_codes WHERE state='redeemed' AND gift_id IS NULL AND redeemed_at < unixepoch() - 300"),
    ...(await storageOverageCounts(env)),
    quota_projection_lagging: await count(env, 'SELECT count(*) AS count FROM quota_projection_subjects WHERE reconcile_at < ?', now - 3600),
    retirement_jobs_due: await count(env, "SELECT count(*) AS count FROM product_retirement_jobs WHERE state IN ('scheduled','unknown') AND retire_after <= ?", now),
    // A lifetime App still needs its product on sale (a later registration change can re-open the task, so check the product).
    // App-specific (custom) products are sold outside Billing, so they are not a Billing task.
    catalog_configuration_required: await count(env, "SELECT count(*) AS count FROM app_catalog_configuration_tasks t WHERE t.state='configuration_required' AND t.task_type='lifetime' AND NOT EXISTS (SELECT 1 FROM products lp WHERE lp.app_id=t.app_id AND lp.kind='lifetime_access' AND lp.state='live')"),
    ai_allowance_pending: await count(env, "SELECT count(*) AS count FROM ai_allowance_assignments WHERE state='pending'"),
    ai_allowance_conflicts: await count(env, "SELECT count(*) AS count FROM ai_allowance_assignments WHERE state='conflict'"),
  };
  const { results: allowanceConflicts } = await env.DB.prepare(`SELECT user_uuid,state,detail_json,updated_at FROM ai_allowance_assignments
    WHERE state IN ('conflict','pending') ORDER BY updated_at LIMIT 20`).bind().all().catch(() => ({ results: [] }));
  const { results: gifts } = await env.DB.prepare(`SELECT gift_id,target_uuid,state,updated_at FROM admin_gifts WHERE state<>'fulfilled'
    ORDER BY updated_at LIMIT 20`).bind().all();
  return json({ checked_at: new Date(now * 1000).toISOString(), checks, incomplete_gifts: gifts,
    ai_allowance_attention: allowanceConflicts.map(row => { let detail = {}; try { detail = JSON.parse(row.detail_json); } catch {} return { user_uuid: row.user_uuid, state: row.state, detail, updated_at: row.updated_at }; }) });
}

async function health(env) {
  const flags = ['STRIPE_CHECKOUT_ENABLED','STRIPE_ADMIN_REFUNDS_ENABLED','STRIPE_PORTAL_ENABLED','SIGNUP_GIFTS_ENABLED',
    'PRIVATE_STORAGE_ENABLED','AI_GATEWAY_ENABLED'];
  let database = false;
  try { database = Boolean(await env.DB.prepare('SELECT 1 AS ok').bind().first()); } catch { database = false; }
  return json({
    release_mode: env.RELEASE_MODE ?? 'local', environment: env.ENVIRONMENT ?? 'local',
    bindings: { database, user_quota: Boolean(env.USER_QUOTA), provider_rate: Boolean(env.PROVIDER_RATE),
      auth_service: Boolean(env.AUTH_SERVICE), assets: Boolean(env.BILLING_ASSETS), email: Boolean(env.EMAIL) },
    flags: Object.fromEntries(flags.map(name => [name.toLowerCase(), env[name] === 'true'])),
    stripe: { mode: env.STRIPE_WEBHOOK_MODE ?? null, configured: Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET) },
  });
}

async function orders(env, params) {
  const state = params.get('payment_status');
  if (state !== null && !['unpaid','paid','failed'].includes(state)) return apiError('invalid_filter', 400);
  const user = params.get('user_uuid');
  if (user !== null && !uuidPattern.test(user)) return apiError('invalid_user', 400);
  const { results } = await env.DB.prepare(`SELECT order_id,user_uuid,app_id,product_id,price_code,currency,unit_amount,checkout_state,
    payment_status,fulfillment_status,stripe_mode,created_at,updated_at,order_kind,plan_id,topup_credits,
    (SELECT COALESCE(SUM(r.amount),0) FROM stripe_refunds r WHERE r.order_id=orders.order_id AND r.status='succeeded') AS refunded_amount,
    (SELECT count(*) FROM admin_refund_requests q WHERE q.order_id=orders.order_id AND q.status<>'confirmed') AS open_refund_requests,
    (SELECT count(*) FROM stripe_disputes d WHERE d.order_id=orders.order_id) AS disputes,
    (SELECT name FROM products p WHERE p.product_id=orders.product_id) AS product_name FROM orders
    WHERE (? IS NULL OR payment_status=?) AND (? IS NULL OR user_uuid=?) ORDER BY created_at DESC LIMIT 100`)
    .bind(state, state, user, user).all();
  return json({ items: results });
}

async function apps(env) {
  const { results } = await env.DB.prepare(`SELECT a.app_id,a.access_model,a.status,a.registry_version,a.storage_enabled,a.storage_policy_id,
      COALESCE((SELECT json_extract(c.config_json,'$.app_name') FROM billing_app_version_commands c WHERE c.app_id=a.app_id ORDER BY c.revision DESC LIMIT 1),
        (SELECT name FROM products p WHERE p.app_id=a.app_id ORDER BY p.generation DESC LIMIT 1)) AS display_name,
      (SELECT count(*) FROM app_entitlements e WHERE e.app_id=a.app_id AND e.revoked_at IS NULL) AS active_entitlements,
      (SELECT count(*) FROM products p WHERE p.app_id=a.app_id AND p.state='live') AS live_products,
      (SELECT group_concat(task_type) FROM app_catalog_configuration_tasks t WHERE t.app_id=a.app_id AND t.state='configuration_required' AND t.task_type='lifetime' AND NOT EXISTS (SELECT 1 FROM products lp WHERE lp.app_id=t.app_id AND lp.kind='lifetime_access' AND lp.state='live')) AS pending_tasks,
      -- A registration that names a storage policy Billing doesn't have yet: the App waits for that policy to activate.
      CASE WHEN a.storage_enabled=1 THEN NULL ELSE COALESCE(a.pending_storage_policy_id, (SELECT json_extract(c.config_json,'$.policy_id') FROM billing_app_version_commands c
        WHERE c.app_id=a.app_id ORDER BY c.revision DESC LIMIT 1)) END AS pending_storage_policy_id
    FROM registered_apps a WHERE a.app_id <> 'billing' ORDER BY a.app_id LIMIT 500`).bind().all();
  return json({ items: results.map(row => ({ ...row, pending_tasks: row.pending_tasks ? row.pending_tasks.split(',') : [] })) });
}

export async function operationsAdmin(path, request, env, ingress) {
  if (!path.startsWith('/v1/admin/')) return null;
  const params = new URL(request.url).searchParams;
  try {
    const userMatch = /^\/v1\/admin\/users\/([A-Za-z0-9_-]{1,100})(?:\/(reset|reset-cards|reset-cards\/revoke))?$/.exec(path);
    if (userMatch) {
      const subject = userMatch[1];
      if (subject === 'admin') return apiError('personal_account_required', 400);
      if (!userMatch[2]) {
        if (request.method !== 'GET') return apiError('method_not_allowed', 405);
        const principal = await requireScope(request, env, ingress, 'operations:read');
        if (principal instanceof Response) return principal;
        return json(await userSummary(env, subject));
      }
      if (request.method !== 'POST') return apiError('method_not_allowed', 405);
      const principal = await requireScope(request, env, ingress, 'grants:write');
      if (principal instanceof Response) return principal;
      const body = await readJsonBody(request, 4096);
      if (!body) return apiError('invalid_request', 400);
      body.user_uuid = subject;
      if (userMatch[2] === 'reset') return submitGift(env, principal, body, [{ kind: 'immediate_reset', reset_kind: body.reset_kind }]);
      if (userMatch[2] === 'reset-cards') return submitGift(env, principal, body,
        [{ kind: 'reset_cards', reset_kind: body.reset_kind, count: body.count, expires_at: body.expires_at ?? null }]);
      if (!validReason(body.reason) || typeof body.card_id !== 'string') return apiError('invalid_revocation', 400);
      const response = await userQuotaCall(env, subject, 'reset-revoke', { id: body.card_id });
      if (response.ok) {
        await audit(env, principal.userUuid, 'reset_card.revoke', subject, body.card_id, body.reason.trim());
        try { await projectQuota(env, subject); } catch { /* Cron catches up. */ }
      }
      return forward(response);
    }
    // Saved gifts and multi-recipient sends (Phase 1).
    const templateMatch = /^\/v1\/admin\/gift-templates(?:\/(gt_[a-f0-9]{32})\/(archive|restore))?$/.exec(path);
    if (templateMatch || path === '/v1/admin/gifts/send') {
      const reading = request.method === 'GET' && !templateMatch?.[1] && path !== '/v1/admin/gifts/send';
      if (!reading && request.method !== 'POST') return apiError('method_not_allowed', 405);
      const principal = await requireScope(request, env, ingress, reading ? 'operations:read' : 'grants:write');
      if (principal instanceof Response) return principal;
      if (reading) return json({ items: await listTemplates(env, { includeArchived: params.get('archived') === '1' }) });
      const body = await readJsonBody(request, 16384);
      if (path === '/v1/admin/gifts/send') return sendGift(env, principal, body);
      if (templateMatch[1]) return setTemplateState(env, principal, templateMatch[1], templateMatch[2], body);
      return saveTemplate(env, principal, body);
    }
    // Storage over the limit: reading needs operations:read; extending a deadline or setting the deletion order needs
    // grants:write and a recent sign-in.
    if (path === '/v1/admin/storage-overages' || path.startsWith('/v1/admin/storage-overages/')) {
      const principal = await requireScope(request, env, ingress, request.method === 'GET' ? 'operations:read' : 'grants:write');
      if (principal instanceof Response) return principal;
      if (request.method === 'POST') { const stale = requireRecentLogin(principal); if (stale) return stale; }
      return storageOverageAdmin(path, request, env, principal);
    }
    // AI credit top-up settings: reading needs operations:read; changing the rate or turning it on needs catalog:write and a recent sign-in.
    if (path === '/v1/admin/credit-topup') {
      const principal = await requireScope(request, env, ingress, request.method === 'GET' ? 'operations:read' : 'catalog:write');
      if (principal instanceof Response) return principal;
      if (request.method === 'POST') { const stale = requireRecentLogin(principal); if (stale) return stale; }
      return creditTopupAdmin(request, env, principal);
    }
    // Custom products: listing needs operations:read; creating and changing them (prices) needs catalog:write and a recent sign-in.
    if (path === '/v1/admin/custom-products' || path.startsWith('/v1/admin/custom-products/')) {
      const principal = await requireScope(request, env, ingress, request.method === 'GET' ? 'operations:read' : 'catalog:write');
      if (principal instanceof Response) return principal;
      if (request.method === 'POST') { const stale = requireRecentLogin(principal); if (stale) return stale; }
      return customProductsAdmin(path, request, env, principal);
    }
    // Automatic gifts: listing needs operations:read; creating and changing rules need grants:write.
    if (path === '/v1/admin/gift-rules' || path.startsWith('/v1/admin/gift-rules/')) {
      const principal = await requireScope(request, env, ingress, request.method === 'GET' ? 'operations:read' : 'grants:write');
      if (principal instanceof Response) return principal;
      return giftRulesAdmin(path, request, env, principal);
    }
    // Gift codes: listing needs operations:read; viewing codes, exporting, creating and revoking need grants:write
    // (codes are bearer secrets); revoking also needs a recent sign-in.
    if (path === '/v1/admin/gift-codes' || path.startsWith('/v1/admin/gift-codes/')) {
      const listing = request.method === 'GET' && path === '/v1/admin/gift-codes';
      const principal = await requireScope(request, env, ingress, listing ? 'operations:read' : 'grants:write');
      if (principal instanceof Response) return principal;
      if (request.method === 'POST' && path.includes('/revoke')) { const stale = requireRecentLogin(principal); if (stale) return stale; }
      return giftCodesAdmin(path, request, env, principal);
    }
    // Revoking: preview (GET) and revoke (POST) one gift, or every gift of a send.
    const revokeMatch = /^\/v1\/admin\/(gifts\/(gift_[a-f0-9]{32})|gift-sends\/(send_[a-f0-9]{32}))\/revoke$/.exec(path);
    if (revokeMatch) {
      if (request.method === 'GET' && revokeMatch[2]) {
        const principal = await requireScope(request, env, ingress, 'grants:write');
        if (principal instanceof Response) return principal;
        const preview = await previewRevocation(env, revokeMatch[2]);
        return preview ? json(preview) : apiError('gift_not_found', 404);
      }
      if (request.method !== 'POST') return apiError('method_not_allowed', 405);
      const principal = await requireScope(request, env, ingress, 'grants:write');
      if (principal instanceof Response) return principal;
      const stale = requireRecentLogin(principal); if (stale) return stale;
      const body = await readJsonBody(request, 2048);
      if (!validReason(body?.reason)) return apiError('reason_required', 400);
      if (revokeMatch[2]) {
        const gift = await revokeGift(env, revokeMatch[2], { actor: principal.userUuid, reason: body.reason.trim() });
        return gift ? json(gift) : apiError('gift_not_found', 404);
      }
      const { results } = await env.DB.prepare("SELECT gift_id, target_uuid FROM admin_gifts WHERE send_id = ? AND state <> 'revoked'").bind(revokeMatch[3]).all();
      const outcomes = [];
      for (const row of results) {
        try { const gift = await revokeGift(env, row.gift_id, { actor: principal.userUuid, reason: body.reason.trim() }); outcomes.push({ gift_id: row.gift_id, user_uuid: row.target_uuid, state: gift?.state }); }
        catch { outcomes.push({ gift_id: row.gift_id, user_uuid: row.target_uuid, state: 'revoking' }); }
      }
      return json({ send_id: revokeMatch[3], revoked: outcomes.filter(item => item.state === 'revoked').length, total: outcomes.length, results: outcomes });
    }
    const giftMatch = /^\/v1\/admin\/gifts(?:\/(gift_[a-f0-9]{32})(\/retry)?)?$/.exec(path);
    if (giftMatch) {
      if (request.method === 'GET') {
        const principal = await requireScope(request, env, ingress, 'operations:read');
        if (principal instanceof Response) return principal;
        if (!giftMatch[1]) return listGifts(env, params);
        const gift = await readGift(env, giftMatch[1]);
        return gift ? json(gift) : apiError('gift_not_found', 404);
      }
      if (request.method !== 'POST') return apiError('method_not_allowed', 405);
      const principal = await requireScope(request, env, ingress, 'grants:write');
      if (principal instanceof Response) return principal;
      if (giftMatch[1]) {
        if (!giftMatch[2]) return apiError('method_not_allowed', 405);
        const gift = await fulfillGift(env, giftMatch[1]);
        if (!gift) return apiError('gift_not_found', 404);
        await audit(env, principal.userUuid, 'gift.retry', gift.target_uuid, gift.gift_id, null);
        return json(gift);
      }
      return submitGift(env, principal, await readJsonBody(request, 16384));
    }
    const routes = {
      '/v1/admin/meters': ['grants:write', ['GET','PUT']],
      '/v1/admin/models': ['operations:read', ['GET','PUT']],
      '/v1/admin/audit': ['operations:read', ['GET']],
      '/v1/admin/reconciliation': ['operations:read', ['GET']],
      '/v1/admin/health': ['operations:read', ['GET']],
      '/v1/admin/orders': ['operations:read', ['GET']],
      '/v1/admin/apps': ['operations:read', ['GET']],
      '/v1/admin/lifetime-apps': ['grants:write', ['GET']],
    };
    const route = routes[path];
    if (!route) return null;
    if (!route[1].includes(request.method)) return apiError('method_not_allowed', 405);
    // Model enablement changes cost exposure; it needs the owner, not just operations:read.
    const scope = path === '/v1/admin/models' && request.method === 'PUT' ? 'owner' : route[0];
    const principal = await requireScope(request, env, ingress, scope);
    if (principal instanceof Response) return principal;
    switch (path) {
      case '/v1/admin/meters': return meterDefinitions(request, env, principal);
      case '/v1/admin/models': return models(request, env, principal);
      case '/v1/admin/audit': return auditFeed(env, params);
      case '/v1/admin/reconciliation': return reconciliation(env);
      case '/v1/admin/health': return health(env);
      case '/v1/admin/orders': return orders(env, params);
      case '/v1/admin/apps': return apps(env);
      case '/v1/admin/lifetime-apps': {
        const { results } = await env.DB.prepare(`SELECT app_id,registry_version FROM registered_apps WHERE access_model='lifetime'
          AND status='active' AND app_id <> 'billing' ORDER BY app_id`).bind().all();
        return json({ items: results });
      }
    }
    return null;
  } catch { return apiError('admin_operation_unavailable', 503); }
}
