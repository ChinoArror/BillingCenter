import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index.mjs';
import { ProviderRate } from '../src/ai/provider-rate.mjs';
import { UserQuota } from '../src/quota/user-quota.mjs';

// Real Worker, all migrations, real UserQuota and ProviderRate objects on node:sqlite.
// The Gemini HTTPS endpoint is simulated; no provider credentials are used.
const billing = 'https://billing.example.invalid';
const accounts = 'https://accounts.example.invalid';

function d1(sqlite) {
  const statement = (sql, args = []) => ({ sql, args, bind(...values) { return statement(sql, values); },
    async first() { return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { return { results: sqlite.prepare(sql).all(...args) }; },
    async run() { return { meta: sqlite.prepare(sql).run(...args) }; } });
  return { prepare: sql => statement(sql), async batch(list) {
    sqlite.exec('BEGIN');
    try { const out = list.map(item => ({ meta: sqlite.prepare(item.sql).run(...item.args) })); sqlite.exec('COMMIT'); return out; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } };
}

function namespace(Class) {
  const objects = new Map();
  return { objects, idFromName: name => name, get(name) {
    if (!objects.has(name)) {
      const db = new DatabaseSync(':memory:');
      const storage = { sql: { exec(query, ...values) { const prepared = db.prepare(query); return { toArray: () => /^\s*(select|with)/i.test(query) ? prepared.all(...values) : (prepared.run(...values), []) }; } },
        transactionSync(work) { db.exec('BEGIN'); try { const r = work(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
      objects.set(name, new Class({ storage }));
    }
    return objects.get(name);
  } };
}

function fakeGemini() {
  const state = { calls: [], usage: { promptTokenCount: 12, candidatesTokenCount: 20, thoughtsTokenCount: 8, totalTokenCount: 40 } };
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    assert.equal(url.origin, 'https://generativelanguage.googleapis.com');
    assert.equal(init.headers['x-goog-api-key'], 'fixture-gemini-key-not-real-000000');
    state.calls.push(url.pathname);
    if (url.pathname === '/v1beta/models') return Response.json({ models: [
      { name: 'models/gemini-fixture-flash', displayName: 'Fixture Flash', inputTokenLimit: 1000, outputTokenLimit: 100, supportedGenerationMethods: ['generateContent', 'streamGenerateContent'] },
      { name: 'models/gemini-fixture-embed', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/text-other', supportedGenerationMethods: ['generateContent'] }] });
    if (url.pathname.endsWith(':generateContent')) return Response.json({ candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: 'Hi' }] } }], usageMetadata: state.usage });
    return new Response('{}', { status: 404 });
  };
  state.restore = () => { globalThis.fetch = original; };
  return state;
}

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(file, dir), 'utf8'));
  sqlite.exec(`INSERT OR IGNORE INTO registered_apps (app_id,registry_version,access_model,status) VALUES ('render',1,'subscription','active');
    INSERT INTO billing_platform_owner (user_uuid) VALUES ('admin');`);
  const tokens = new Map();
  let n = 0;
  const env = {
    AUTH_BROWSER_ORIGIN: accounts, AUTH_SERVER_ORIGIN: accounts, BILLING_BFF_KEY: 'isolated-fixture-billing-bff-sealing-key',
    BILLING_AUTH_SERVICE_TOKEN: 'isolated-fixture-billing-service-token', DB: d1(sqlite),
    AI_GATEWAY_ENABLED: 'true', GEMINI_API_KEY: 'fixture-gemini-key-not-real-000000', GEMINI_PROJECT_CODE: 'gemini-primary',
    PROVIDER_RATE: namespace(ProviderRate), USER_QUOTA: namespace(UserQuota),
    AUTH_SERVICE: { async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/token')) { const t = 'access-' + (++n); tokens.set(t, env.subject); return Response.json({ access_token: t, refresh_token: 'r' + n, expires_in: 900, token_type: 'Bearer' }); }
      const sub = tokens.get(request.headers.get('authorization')?.slice(7));
      return sub ? Response.json({ active: true, sub, client_id: 'billing', sid: 'grant-session-1', ...(sub === 'admin' ? { identity_type: 'admin', authenticated_at: Math.floor(Date.now() / 1000) } : {}) }) : Response.json({}, { status: 401 });
    } },
  };
  const call = (path, init = {}) => worker.fetch(new Request(billing + path, init), env);
  async function login(subject) {
    env.subject = subject;
    const start = await call('/auth/login?return_to=%2F');
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const done = await call('/auth/callback?' + new URLSearchParams({ code: 'fixture-code-0123456789', state }), { headers: { cookie: start.headers.get('set-cookie').split(';')[0] } });
    const cookie = done.headers.getSetCookie().find(line => line.startsWith('__Host-billing_session=')).split(';')[0];
    return (path, body, headers = {}) => call(path, body === undefined ? { headers: { cookie } }
      : { method: 'POST', body: JSON.stringify(body), headers: { cookie, origin: billing, 'content-type': 'application/json', ...headers } });
  }
  return { sqlite, env, call, login };
}

const limits = { provider_model: 'gemini-fixture-flash', rate_rpm: 10, rate_tpm: 100000, rate_rpd: 100, concurrency: 2, daily_token_cap: 1000, daily_cost_cap: null, reason: 'Pool limits' };
const alias = (code, extra = {}) => ({ model_code: code, label: code.toUpperCase(), provider_model: 'gemini-fixture-flash', max_input_bytes: 4096,
  max_output_tokens: 64, reserve_units: 500, usage_weight: 100, enabled: true, app_ids: null, plan_ids: null,
  input_cost_per_mtok: null, output_cost_per_mtok: null, expected_version: 0, reason: 'Map alias', ...extra });

test('administrators map aliases to upstream models without redeploying; aliases share one provider pool', async () => {
  const gemini = fakeGemini();
  const f = fixture();
  try {
    const admin = await f.login('admin');
    assert.equal((await admin('/v1/admin/ai/models', alias('gemini-a'))).status, 409, 'provider limits first');
    assert.equal((await admin('/v1/admin/ai/limits', { ...limits, concurrency: 0 })).status, 400);
    assert.equal((await admin('/v1/admin/ai/limits', limits)).status, 200);
    assert.equal((await admin('/v1/admin/ai/models', alias('gemini-a'))).status, 201);
    assert.equal((await admin('/v1/admin/ai/models', alias('gemini-b', { usage_weight: 250 }))).status, 201);
    assert.equal((await admin('/v1/admin/ai/models', alias('gemini-a'))).status, 409, 'stale version');
    assert.equal((await admin('/v1/admin/ai/models', alias('bad', { provider_model: 'other-model' }))).status, 400);
    // Connectivity check lists only Gemini models that support generateContent; the key never appears.
    const check = await admin('/v1/admin/ai/check', {});
    const checked = await check.json();
    assert.deepEqual(checked.models.map(m => m.name), ['gemini-fixture-flash']);
    assert.equal((await admin('/v1/admin/ai/check', {})).status, 429, 'rate limited');
    const view = await (await admin('/v1/admin/ai/models')).json();
    assert.equal(view.provider_configured, true);
    assert.equal(view.items.length, 2);
    assert.ok(view.items.every(item => item.upstream_listed === true));
    assert.equal(view.provider_limits[0].aliases, 2);
    assert.ok(!JSON.stringify(view).includes('fixture-gemini-key'), 'credential never returned');

    // A user generation through alias B is weighted (40 tokens x 2.5 = 100 units) and shares A's pool.
    const user = await f.login('user-1');
    await f.env.USER_QUOTA.get('user-1').fetch(new Request('https://quota.internal/plan', { method: 'POST', body: JSON.stringify({ version: 1, session: 5000, weekly: 50000 }) }));
    const generate = (code, op) => user('/v1/ai/generate', { model_code: code, input: 'Hello', operation_id: op }, { 'idempotency-key': op });
    const result = await generate('gemini-b', 'operation-fixture-0001');
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { request_id: 'operation-fixture-0001', text: 'Hi', usage: { total_tokens: 40, billed_units: 100 } });
    const fact = f.sqlite.prepare('SELECT model_code, total_tokens, thinking_tokens, billed_units, result FROM ai_usage_facts').get();
    assert.deepEqual({ ...fact }, { model_code: 'gemini-b', total_tokens: 40, thinking_tokens: 8, billed_units: 100, result: 'succeeded' });
    assert.equal(f.env.PROVIDER_RATE.objects.size, 1, 'both aliases use one limiter object');
    // Daily token cap (1000) is shared: exhaust it through the pool, then alias A is refused too.
    gemini.usage = { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 980 };
    assert.equal((await generate('gemini-a', 'operation-fixture-0002')).status, 503, 'over reservation is not settled');
    const refused = await generate('gemini-a', 'operation-fixture-0003');
    assert.equal(refused.status, 429);
    assert.equal((await refused.json()).code, 'provider_token_cap_reached');
    // Usage feed for administrators.
    const usage = await (await admin('/v1/admin/ai/usage')).json();
    assert.equal(usage.items.length, 3);
  } finally { gemini.restore(); f.sqlite.close(); }
});

test('aliases can be limited to Apps and subscription plans; disabled aliases are not listed', async () => {
  const gemini = fakeGemini();
  const f = fixture();
  try {
    const admin = await f.login('admin');
    await admin('/v1/admin/ai/limits', limits);
    await admin('/v1/admin/ai/models', alias('gemini-pro', { plan_ids: ['render-pro'] }));
    await admin('/v1/admin/ai/models', alias('gemini-render', { app_ids: ['render'] }));
    await admin('/v1/admin/ai/models', alias('gemini-off', { enabled: false }));
    await admin('/v1/admin/ai/models', alias('gemini-open'));
    const user = await f.login('user-1');
    const models = await (await user('/v1/models')).json();
    assert.deepEqual(models.items.map(item => item.model_code), ['gemini-open'], 'Billing app context: no plan, not the render App');
    const denied = await user('/v1/ai/generate', { model_code: 'gemini-pro', input: 'Hi', operation_id: 'operation-fixture-0100' }, { 'idempotency-key': 'operation-fixture-0100' });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, 'model_not_available_for_plan');
    // With a live subscription to the plan, the plan-gated alias becomes available.
    f.sqlite.exec(`INSERT INTO subscription_plans (plan_id,app_id,plan_code,name,version,state,created_by,updated_by) VALUES ('render-pro','render','pro','Pro',1,'active','admin','admin');
      INSERT INTO orders (order_id,stripe_account,stripe_mode,user_uuid,operation_id,request_fingerprint,product_id,product_generation,price_code,price_version,
        stripe_price_id,app_id,quantity,currency,unit_amount,checkout_state,created_at,updated_at,order_kind,plan_id)
        SELECT 'order-1','acct_fixture','test','user-1','op','fp','sub_render-pro',1,'sub-render-pro-month',1,'price_x','render',1,'hkd',100,'complete',0,0,'subscription','render-pro'
        WHERE 0;`);
    f.sqlite.exec('PRAGMA foreign_keys=OFF');
    f.sqlite.exec(`INSERT INTO subscriptions (stripe_account,stripe_mode,stripe_subscription_id,order_id,user_uuid,app_id,plan_id,stripe_customer_id,stripe_price_id,status,provider_updated_at,updated_at)
      VALUES ('acct_fixture','test','sub_1','order-1','user-1','render','render-pro','cus_1','price_x','active',0,0)`);
    const unlocked = await (await user('/v1/models')).json();
    assert.deepEqual(unlocked.items.map(item => item.model_code), ['gemini-open', 'gemini-pro']);
  } finally { gemini.restore(); f.sqlite.close(); }
});

test('the provider pool enforces concurrency and releases admissions with actual tokens', async () => {
  const rate = namespace(ProviderRate).get('pool');
  const admit = id => rate.fetch(new Request('https://rate.internal/admit', { method: 'POST', body: JSON.stringify({ id, input_units: 10, rpm: 100, tpm: 100000, rpd: 1000, concurrency: 1, daily_token_cap: 100 }) }));
  assert.equal((await admit('admission-000001')).status, 200);
  const busy = await admit('admission-000002');
  assert.equal(busy.status, 429);
  assert.equal((await busy.json()).code, 'provider_concurrency_limited');
  await rate.fetch(new Request('https://rate.internal/release', { method: 'POST', body: JSON.stringify({ id: 'admission-000001', tokens: 85, cost: null }) }));
  assert.equal((await admit('admission-000003')).status, 200, 'released slot is reusable');
  await rate.fetch(new Request('https://rate.internal/release', { method: 'POST', body: JSON.stringify({ id: 'admission-000003', tokens: 10 }) }));
  const capped = await admit('admission-000004');
  assert.equal((await capped.json()).code, 'provider_token_cap_reached', '85 + 10 + 10 > 100');
});

test('provider costs carry an explicit currency; units are reported separately from money', async () => {
  const gemini = fakeGemini();
  const f = fixture();
  try {
    const admin = await f.login('admin');
    assert.equal((await admin('/v1/admin/ai/limits', limits)).status, 200);
    // Token prices and cost caps are refused until the owner sets a currency.
    const priced = await admin('/v1/admin/ai/models', alias('gemini-a', { input_cost_per_mtok: 75000, output_cost_per_mtok: 300000 }));
    assert.equal(priced.status, 409);
    assert.equal((await priced.json()).code, 'cost_currency_required');
    assert.equal((await (await admin('/v1/admin/ai/limits', { ...limits, daily_cost_cap: 50_000_000 })).json()).code, 'cost_currency_required');
    assert.equal((await admin('/v1/admin/ai/cost-currency', { currency: 'usd', reason: 'Provider invoices' })).status, 400, 'ISO 4217 upper-case code');
    assert.equal((await admin('/v1/admin/ai/cost-currency', { currency: 'USD' })).status, 400, 'audit reason required');
    assert.equal((await admin('/v1/admin/ai/cost-currency', { currency: 'USD', reason: 'Provider invoices in USD' })).status, 200);
    assert.equal((await admin('/v1/admin/ai/models', alias('gemini-a', { input_cost_per_mtok: 75000, output_cost_per_mtok: 300000 }))).status, 201);
    assert.equal((await admin('/v1/admin/ai/limits', { ...limits, daily_cost_cap: 50_000_000 })).status, 200);
    // Once costs exist, the currency cannot be switched silently.
    const switched = await admin('/v1/admin/ai/cost-currency', { currency: 'EUR', reason: 'Switch' });
    assert.equal(switched.status, 409);
    assert.equal((await switched.json()).code, 'cost_currency_in_use');
    const view = await (await admin('/v1/admin/ai/models')).json();
    assert.deepEqual(view.units, { quota: 'weighted_usage_units', credits: 'weighted_usage_units', cost: 'currency_micros' });
    assert.equal(view.cost_settings.currency, 'USD');
    assert.equal(view.provider_limits[0].daily_cost_cap, 50_000_000, 'stored as micro-units of USD');
    assert.deepEqual(view.recent_24h, { succeeded: 0, failed: 0, unknown: 0, last_bucket: null }, 'no requests: health unknown, not healthy');
    // Non-owners cannot change the currency.
    f.sqlite.exec("INSERT INTO billing_admin_roles (user_uuid, scope) VALUES ('ops-1','operations:read')");
    const ops = await f.login('ops-1');
    assert.equal((await ops('/v1/admin/ai/cost-currency', { currency: 'USD', reason: 'Try' })).status, 403);
  } finally { gemini.restore(); f.sqlite.close(); }
});
