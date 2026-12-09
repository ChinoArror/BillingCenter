// AdminDash management of AI model aliases, shared provider limits, connectivity checks and usage
// (owner decision 2026-12-06). Mappings live in D1, so changing an alias never needs a redeploy.
// The provider key is never returned; checks report only model metadata and a status.
import { apiError, noStore } from '../account-session.mjs';
import { readJsonBody } from '../json-body.mjs';
import { requireScope } from '../operations.mjs';

const json = (value, status = 200) => Response.json(value, { status, headers: noStore });
const epoch = () => Math.floor(Date.now() / 1000);
const validReason = value => typeof value === 'string' && value.trim().length >= 3 && value.length <= 300;
export const modelCodePattern = /^[a-z][a-z0-9_.-]{0,63}$/;
export const providerModelPattern = /^gemini-[A-Za-z0-9._-]{1,80}$/;
const idList = value => value === null || (Array.isArray(value) && value.length <= 64 && new Set(value).size === value.length
  && value.every(item => typeof item === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(item)));
const intIn = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const optionalInt = (value, min, max) => value === null || value === undefined || intIn(value, min, max);

export function geminiConfigured(env) {
  return typeof env.GEMINI_API_KEY === 'string' && env.GEMINI_API_KEY.length >= 20 && typeof env.GEMINI_PROJECT_CODE === 'string'
    && /^[a-z0-9][a-z0-9-]{2,62}$/.test(env.GEMINI_PROJECT_CODE);
}

async function costCurrency(env) {
  const row = await env.DB.prepare('SELECT currency, updated_by, updated_at FROM ai_cost_settings WHERE singleton=1').bind().first().catch(() => null);
  return row ? { currency: row.currency, updated_by: row.updated_by, updated_at: row.updated_at } : { currency: null };
}

// ISO 4217 alphabetic code chosen by the owner (for example the currency the provider invoices in). Not inferred.
async function saveCostCurrency(env, principal, body) {
  if (!body || !validReason(body.reason)) return apiError('audit_reason_required', 400);
  if (typeof body.currency !== 'string' || !/^[A-Z]{3}$/.test(body.currency)) return apiError('invalid_cost_currency', 400);
  // Owner decision (10 Dec 2026): AI usage, allowances and credits are measured in US dollars.
  if (body.currency !== 'USD') return apiError('cost_currency_fixed_usd', 400);
  const current = await costCurrency(env);
  // Existing cost values were entered in the old unit; changing the currency later would silently re-denominate them.
  const priced = await env.DB.prepare(`SELECT (SELECT COUNT(*) FROM ai_models WHERE input_cost_per_mtok IS NOT NULL OR output_cost_per_mtok IS NOT NULL)
    + (SELECT COUNT(*) FROM ai_provider_limits WHERE daily_cost_cap IS NOT NULL) AS n`).bind().first();
  if (current.currency && current.currency !== body.currency && Number(priced?.n || 0) > 0) return apiError('cost_currency_in_use', 409);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO ai_cost_settings (singleton,currency,updated_by,updated_at) VALUES (1,?,?,?)
      ON CONFLICT(singleton) DO UPDATE SET currency=excluded.currency, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
      .bind(body.currency, principal.userUuid, epoch()),
    env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,target,reason,detail_json) VALUES (?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), principal.userUuid, 'ai_cost_currency.update', body.currency, body.reason.trim(),
        JSON.stringify({ previous: current.currency, currency: body.currency, existing_cost_values: Number(priced?.n || 0) })),
  ]);
  return json({ currency: body.currency });
}

async function overview(env) {
  const project = env.GEMINI_PROJECT_CODE ?? null;
  const [models, limits, check, usage] = await Promise.all([
    env.DB.prepare(`SELECT model_code,label,project_code,provider_model,max_input_bytes,max_output_tokens,reserve_units,enabled,usage_weight,
      app_ids_json,plan_ids_json,input_cost_per_mtok,output_cost_per_mtok,version,updated_by,updated_at FROM ai_models ORDER BY model_code`).bind().all(),
    env.DB.prepare(`SELECT project_code,provider_model,rate_rpm,rate_tpm,rate_rpd,concurrency,daily_token_cap,daily_cost_cap,updated_at,
      (SELECT COUNT(*) FROM ai_models m WHERE m.project_code=l.project_code AND m.provider_model=l.provider_model) AS aliases
      FROM ai_provider_limits l ORDER BY project_code,provider_model`).bind().all(),
    project ? env.DB.prepare('SELECT checked_at,status,models_json,detail FROM ai_provider_checks WHERE project_code=?').bind(project).first() : null,
    env.DB.prepare(`SELECT model_code, SUM(requests) AS requests, SUM(succeeded) AS succeeded, SUM(failed) AS failed, SUM(unknown) AS unknown,
      SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, SUM(thinking_tokens) AS thinking_tokens,
      SUM(total_tokens) AS total_tokens, SUM(billed_units) AS billed_units
      FROM ai_usage_hours WHERE bucket >= ? GROUP BY model_code ORDER BY model_code`).bind(epoch() - 7 * 86400).all(),
  ]);
  // Health is judged from real requests, not from configuration or a past check.
  const recent = await env.DB.prepare(`SELECT COALESCE(SUM(succeeded),0) AS succeeded, COALESCE(SUM(failed),0) AS failed, COALESCE(SUM(unknown),0) AS unknown,
    MAX(bucket) AS last_bucket FROM ai_usage_hours WHERE bucket >= ?`).bind(epoch() - 86400).first().catch(() => null);
  const { results: plans } = await env.DB.prepare(`SELECT plan_id, app_id, name, state FROM subscription_plans WHERE state<>'retired' ORDER BY app_id, plan_id`).bind().all();
  const { results: apps } = await env.DB.prepare(`SELECT app_id FROM registered_apps WHERE status='active' ORDER BY app_id`).bind().all();
  const available = check ? JSON.parse(check.models_json) : [];
  const costSettings = await costCurrency(env);
  const prices = new Map(models.results.map(row => [row.model_code, row]));
  const usage7d = usage.results.map(row => {
    const model = prices.get(row.model_code);
    const priced = model && (model.input_cost_per_mtok != null || model.output_cost_per_mtok != null);
    // Estimated provider cost in micro-units of the cost currency, at the alias prices configured now.
    const estimated = priced ? Math.ceil(((row.input_tokens ?? 0) * (model.input_cost_per_mtok ?? 0)
      + ((row.output_tokens ?? 0) + (row.thinking_tokens ?? 0)) * (model.output_cost_per_mtok ?? 0)) / 1_000_000) : null;
    return { ...row, estimated_cost_micros: estimated };
  });
  return json({
    // Units: tokens are provider tokens; billed_units are the request's cost in micro-dollars, the unit of the 5-hour and
    // weekly allowances and of Extra AI Credits (1 credit = US$1 = 1,000,000); *_cost_* values are micro-dollars.
    units: { quota: 'usd_micros', credits: 'usd_micros', cost: 'usd_micros' },
    cost_settings: costSettings,
    recent_24h: recent ? { succeeded: Number(recent.succeeded), failed: Number(recent.failed), unknown: Number(recent.unknown), last_bucket: recent.last_bucket ?? null } : null,
    gateway_enabled: env.AI_GATEWAY_ENABLED === 'true', provider_configured: geminiConfigured(env), project_code: project,
    items: models.results.map(row => ({ ...row, enabled: row.enabled === 1, app_ids: row.app_ids_json ? JSON.parse(row.app_ids_json) : null,
      plan_ids: row.plan_ids_json ? JSON.parse(row.plan_ids_json) : null, app_ids_json: undefined, plan_ids_json: undefined,
      upstream_listed: check ? available.some(item => item.name === row.provider_model) : null })),
    provider_limits: limits.results, last_check: check ? { ...check, models: available, models_json: undefined } : null,
    usage_7d: usage7d, plans, apps: apps.map(row => row.app_id),
  });
}

async function saveModel(env, principal, body) {
  if (!body || !validReason(body.reason)) return apiError('audit_reason_required', 400);
  const project = env.GEMINI_PROJECT_CODE;
  if (!project) return apiError('provider_not_configured', 409);
  if (typeof body.model_code !== 'string' || !modelCodePattern.test(body.model_code) || typeof body.label !== 'string'
      || !body.label.trim() || body.label.length > 80 || typeof body.provider_model !== 'string' || !providerModelPattern.test(body.provider_model)
      || !intIn(body.max_input_bytes, 1, 65536) || !intIn(body.max_output_tokens, 1, 65536) || !intIn(body.reserve_units, 1, 1_000_000_000)
      || !intIn(body.usage_weight, 1, 100_000) || typeof body.enabled !== 'boolean' || !idList(body.app_ids ?? null) || !idList(body.plan_ids ?? null)
      || !optionalInt(body.input_cost_per_mtok, 0, 1e12) || !optionalInt(body.output_cost_per_mtok, 0, 1e12)
      || !Number.isSafeInteger(body.expected_version) || body.expected_version < 0) return apiError('invalid_model', 400);
  // Requests are charged at the token prices, so an alias can be turned on only with both prices.
  if (body.enabled && (body.input_cost_per_mtok == null || body.output_cost_per_mtok == null)) return apiError('model_prices_required', 400);
  const pool = await env.DB.prepare('SELECT 1 FROM ai_provider_limits WHERE project_code=? AND provider_model=?').bind(project, body.provider_model).first();
  if (!pool) return apiError('provider_limits_required', 409);
  const existing = await env.DB.prepare('SELECT version, input_cost_per_mtok, output_cost_per_mtok FROM ai_models WHERE model_code=?').bind(body.model_code).first();
  if ((existing?.version ?? 0) !== body.expected_version) return apiError('model_version_conflict', 409);
  // New or changed token prices need a confirmed cost currency; unchanged legacy values can be kept while editing.
  const costChanged = (body.input_cost_per_mtok ?? null) !== (existing?.input_cost_per_mtok ?? null)
    || (body.output_cost_per_mtok ?? null) !== (existing?.output_cost_per_mtok ?? null);
  if (costChanged && (body.input_cost_per_mtok != null || body.output_cost_per_mtok != null) && !(await costCurrency(env)).currency) {
    return apiError('cost_currency_required', 409);
  }
  const version = body.expected_version + 1;
  const values = [body.label.trim(), project, body.provider_model, body.max_input_bytes, body.max_output_tokens, body.reserve_units,
    Number(body.enabled), body.usage_weight, body.app_ids ? JSON.stringify(body.app_ids) : null, body.plan_ids ? JSON.stringify(body.plan_ids) : null,
    body.input_cost_per_mtok ?? null, body.output_cost_per_mtok ?? null, version, principal.userUuid, epoch()];
  const snapshot = { model_code: body.model_code, label: values[0], provider_model: body.provider_model, max_input_bytes: body.max_input_bytes,
    max_output_tokens: body.max_output_tokens, reserve_units: body.reserve_units, enabled: body.enabled, usage_weight: body.usage_weight,
    app_ids: body.app_ids ?? null, plan_ids: body.plan_ids ?? null, input_cost_per_mtok: values[10], output_cost_per_mtok: values[11] };
  const write = existing
    ? env.DB.prepare(`UPDATE ai_models SET label=?,project_code=?,provider_model=?,max_input_bytes=?,max_output_tokens=?,reserve_units=?,enabled=?,
        usage_weight=?,app_ids_json=?,plan_ids_json=?,input_cost_per_mtok=?,output_cost_per_mtok=?,version=?,updated_by=?,updated_at=?
        WHERE model_code=? AND version=?`).bind(...values, body.model_code, body.expected_version)
    : env.DB.prepare(`INSERT INTO ai_models (label,project_code,provider_model,max_input_bytes,max_output_tokens,reserve_units,enabled,usage_weight,
        app_ids_json,plan_ids_json,input_cost_per_mtok,output_cost_per_mtok,version,updated_by,updated_at,model_code)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(...values, body.model_code);
  try {
    const [result] = await env.DB.batch([write,
      env.DB.prepare('INSERT INTO ai_model_audit (model_code,version,actor,action,snapshot_json,reason) VALUES (?,?,?,?,?,?)')
        .bind(body.model_code, version, principal.userUuid, existing ? 'update' : 'create', JSON.stringify(snapshot), body.reason.trim()),
      env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,target,reason,detail_json) VALUES (?,?,?,?,?,?)')
        .bind(crypto.randomUUID(), principal.userUuid, existing ? 'ai_model.update' : 'ai_model.create', body.model_code, body.reason.trim(), JSON.stringify(snapshot)),
    ]);
    if (existing && !Number(result.meta?.changes || 0)) throw new Error('conflict');
  } catch { return apiError('model_version_conflict', 409); }
  return json({ model_code: body.model_code, version }, existing ? 200 : 201);
}

async function saveLimits(env, principal, body) {
  if (!body || !validReason(body.reason)) return apiError('audit_reason_required', 400);
  if (body.daily_cost_cap != null && !(await costCurrency(env)).currency) {
    const previous = typeof body.provider_model === 'string' && env.GEMINI_PROJECT_CODE ? await env.DB.prepare('SELECT daily_cost_cap FROM ai_provider_limits WHERE project_code=? AND provider_model=?')
      .bind(env.GEMINI_PROJECT_CODE, body.provider_model).first() : null;
    if ((previous?.daily_cost_cap ?? null) !== body.daily_cost_cap) return apiError('cost_currency_required', 409);
  }
  const project = env.GEMINI_PROJECT_CODE;
  if (!project) return apiError('provider_not_configured', 409);
  if (typeof body.provider_model !== 'string' || !providerModelPattern.test(body.provider_model) || !intIn(body.rate_rpm, 1, 1_000_000)
      || !intIn(body.rate_tpm, 1, 1_000_000_000) || !intIn(body.rate_rpd, 1, 100_000_000) || !intIn(body.concurrency, 1, 1000)
      || !optionalInt(body.daily_token_cap, 1, 1e13) || !optionalInt(body.daily_cost_cap, 1, 1e13)) return apiError('invalid_provider_limits', 400);
  const values = [body.rate_rpm, body.rate_tpm, body.rate_rpd, body.concurrency, body.daily_token_cap ?? null, body.daily_cost_cap ?? null, principal.userUuid, epoch()];
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO ai_provider_limits (project_code,provider_model,rate_rpm,rate_tpm,rate_rpd,concurrency,daily_token_cap,daily_cost_cap,updated_by,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_code,provider_model) DO UPDATE SET rate_rpm=excluded.rate_rpm,rate_tpm=excluded.rate_tpm,
      rate_rpd=excluded.rate_rpd,concurrency=excluded.concurrency,daily_token_cap=excluded.daily_token_cap,daily_cost_cap=excluded.daily_cost_cap,
      updated_by=excluded.updated_by,updated_at=excluded.updated_at`).bind(project, body.provider_model, ...values),
    env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,target,reason,detail_json) VALUES (?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), principal.userUuid, 'ai_limits.update', body.provider_model, body.reason.trim(),
        JSON.stringify({ rate_rpm: body.rate_rpm, rate_tpm: body.rate_tpm, rate_rpd: body.rate_rpd, concurrency: body.concurrency,
          daily_token_cap: values[4], daily_cost_cap: values[5] })),
  ]);
  return json({ project_code: project, provider_model: body.provider_model });
}

// Lists the models the configured key can call (generateContent), so the administrator can map aliases.
export async function checkProvider(env, fetcher = fetch) {
  const project = env.GEMINI_PROJECT_CODE;
  if (!geminiConfigured(env)) return { status: 'unknown', models: [], detail: 'provider_not_configured' };
  const models = [];
  let status = 'pass';
  let detail = null;
  try {
    let token = '';
    for (let page = 0; page < 5; page++) {
      const query = new URLSearchParams({ pageSize: '1000', ...(token ? { pageToken: token } : {}) });
      const response = await fetcher('https://generativelanguage.googleapis.com/v1beta/models?' + query, {
        headers: { 'x-goog-api-key': env.GEMINI_API_KEY }, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      if (!response.ok) { status = 'fail'; detail = 'provider_http_' + response.status; await response.body?.cancel(); break; }
      const body = await response.json();
      for (const item of body.models ?? []) {
        const name = String(item.name ?? '').replace(/^models\//, '');
        if (!providerModelPattern.test(name) || !(item.supportedGenerationMethods ?? []).includes('generateContent')) continue;
        models.push({ name, display_name: String(item.displayName ?? name).slice(0, 120),
          input_token_limit: Number.isSafeInteger(item.inputTokenLimit) ? item.inputTokenLimit : null,
          output_token_limit: Number.isSafeInteger(item.outputTokenLimit) ? item.outputTokenLimit : null,
          streaming: (item.supportedGenerationMethods ?? []).includes('streamGenerateContent') || null });
      }
      token = body.nextPageToken ?? '';
      if (!token) break;
    }
  } catch { status = 'fail'; detail = 'provider_unreachable'; }
  models.sort((a, b) => a.name.localeCompare(b.name));
  await env.DB.prepare(`INSERT INTO ai_provider_checks (project_code,checked_at,status,models_json,detail) VALUES (?,?,?,?,?)
    ON CONFLICT(project_code) DO UPDATE SET checked_at=excluded.checked_at,status=excluded.status,models_json=excluded.models_json,detail=excluded.detail`)
    .bind(project, epoch(), status, JSON.stringify(models), detail).run();
  return { status, models, detail };
}

async function usage(env, params) {
  const before = params.has('before') ? Number(params.get('before')) : 8_000_000_000;
  if (!Number.isSafeInteger(before)) return apiError('invalid_cursor', 400);
  const { results } = await env.DB.prepare(`SELECT app_id, operation_id, model_code, recorded_at, result, input_tokens, output_tokens,
    cached_tokens, thinking_tokens, total_tokens, billed_units FROM ai_usage_facts WHERE recorded_at < ? ORDER BY recorded_at DESC LIMIT 101`).bind(before).all();
  const items = results.slice(0, 100);
  return json({ items, next_before: results.length > 100 ? items.at(-1).recorded_at : null });
}

export async function aiAdmin(path, request, env, ingress) {
  const routes = { '/v1/admin/ai/models': ['GET','POST'], '/v1/admin/ai/limits': ['POST'], '/v1/admin/ai/check': ['POST'], '/v1/admin/ai/usage': ['GET'],
    '/v1/admin/ai/cost-currency': ['POST'] };
  if (!routes[path]) return null;
  if (!routes[path].includes(request.method)) return apiError('method_not_allowed', 405);
  try {
    // Mapping and limit changes alter cost exposure: owner only. Reads and checks need operations:read.
    const writing = request.method === 'POST' && path !== '/v1/admin/ai/check';
    const principal = await requireScope(request, env, ingress, writing ? 'owner' : 'operations:read');
    if (principal instanceof Response) return principal;
    if (path === '/v1/admin/ai/usage') return await usage(env, new URL(request.url).searchParams);
    if (path === '/v1/admin/ai/check') {
      const last = env.GEMINI_PROJECT_CODE && await env.DB.prepare('SELECT checked_at FROM ai_provider_checks WHERE project_code=?').bind(env.GEMINI_PROJECT_CODE).first();
      if (last && epoch() - last.checked_at < 30) return apiError('check_rate_limited', 429);
      return json(await checkProvider(env));
    }
    if (request.method === 'GET') return await overview(env);
    const body = await readJsonBody(request, 8192);
    if (path === '/v1/admin/ai/cost-currency') return await saveCostCurrency(env, principal, body);
    return path === '/v1/admin/ai/limits' ? await saveLimits(env, principal, body) : await saveModel(env, principal, body);
  } catch { return apiError('ai_admin_unavailable', 503); }
}
