// Controlled live check of the AI Gateway against the real Gemini Developer API, through the real
// Billing Worker handler with an isolated in-memory D1, real UserQuota and ProviderRate objects and a
// synthetic AuthCenter. Uses a few tiny requests (maxOutputTokens <= 16). Never prints the key.
//
//   GEMINI_API_KEY=... node scripts/gemini-live-check.mjs [provider-model]
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.mjs';
import { ProviderRate } from '../src/ai/provider-rate.mjs';
import { UserQuota } from '../src/quota/user-quota.mjs';

const key = process.env.GEMINI_API_KEY;
if (!key || key.length < 20) { console.error('GEMINI_API_KEY is not set'); process.exit(2); }
const providerModel = process.argv[2] || 'gemini-3.5-flash-lite';
const origin = 'https://billing.check.invalid';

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
      const storage = { sql: { exec(query, ...values) { const p = db.prepare(query); return { toArray: () => /^\s*(select|with)/i.test(query) ? p.all(...values) : (p.run(...values), []) }; } },
        transactionSync(work) { db.exec('BEGIN'); try { const r = work(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
      objects.set(name, new Class({ storage }));
    }
    return objects.get(name);
  } };
}

const sqlite = new DatabaseSync(':memory:');
const dir = new URL('../migrations/', import.meta.url);
for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(file, dir), 'utf8'));
sqlite.exec("INSERT INTO billing_platform_owner (user_uuid) VALUES ('admin')");
const tokens = new Map();
let n = 0;
const env = {
  AUTH_BROWSER_ORIGIN: 'https://accounts.check.invalid', AUTH_SERVER_ORIGIN: 'https://accounts.check.invalid',
  BILLING_BFF_KEY: 'live-check-only-billing-bff-sealing-key', BILLING_AUTH_SERVICE_TOKEN: 'live-check-only-service-token', DB: d1(sqlite),
  AI_GATEWAY_ENABLED: 'true', GEMINI_API_KEY: key, GEMINI_PROJECT_CODE: 'gemini-primary',
  PROVIDER_RATE: namespace(ProviderRate), USER_QUOTA: namespace(UserQuota),
  AUTH_SERVICE: { async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path.endsWith('/token')) { const t = 'access-' + (++n); tokens.set(t, env.subject); return Response.json({ access_token: t, refresh_token: 'r' + n, expires_in: 900, token_type: 'Bearer' }); }
    const sub = tokens.get(request.headers.get('authorization')?.slice(7));
    return sub ? Response.json({ active: true, sub, client_id: 'billing', sid: 'grant', ...(sub === 'admin' ? { identity_type: 'admin', authenticated_at: Math.floor(Date.now() / 1000) } : {}) }) : Response.json({}, { status: 401 });
  } },
};
const call = (path, init = {}) => worker.fetch(new Request(origin + path, init), env, { waitUntil() {}, passThroughOnException() {} });
async function login(subject) {
  env.subject = subject;
  const start = await call('/auth/login?return_to=%2F');
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const done = await call('/auth/callback?' + new URLSearchParams({ code: 'live-check-code-0123456789', state }), { headers: { cookie: start.headers.get('set-cookie').split(';')[0] } });
  const cookie = done.headers.getSetCookie().find(line => line.startsWith('__Host-billing_session=')).split(';')[0];
  return (path, body, headers = {}) => call(path, body === undefined ? { headers: { cookie } }
    : { method: 'POST', body: JSON.stringify(body), headers: { cookie, origin, 'content-type': 'application/json', ...headers } });
}
const results = [];
const record = (name, pass, detail) => { results.push({ name, pass, detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? ' :: ' + detail : '')); };

const admin = await login('admin');
const check = await (await admin('/v1/admin/ai/check', {})).json();
record('connectivity: model list via admin check', check.status === 'pass' && check.models.length > 0, `status=${check.status} models=${check.models.length}`);
record('selected upstream model is listed', check.models.some(m => m.name === providerModel), providerModel);
await admin('/v1/admin/ai/limits', { provider_model: providerModel, rate_rpm: 30, rate_tpm: 20000, rate_rpd: 50, concurrency: 2, daily_token_cap: 5000, reason: 'Live check pool' });
await admin('/v1/admin/ai/limits', { provider_model: 'gemini-2.5-flash-lite', rate_rpm: 5, rate_tpm: 20000, rate_rpd: 50, concurrency: 1, reason: 'Retired model pool' });
const alias = (code, model, extra = {}) => admin('/v1/admin/ai/models', { model_code: code, label: code, provider_model: model, max_input_bytes: 1024,
  max_output_tokens: 16, reserve_units: 64, usage_weight: 100, enabled: true, app_ids: null, plan_ids: null, expected_version: 0, reason: 'Live check alias', ...extra });
record('alias gemini-a created', (await alias('gemini-a', providerModel)).status === 201);
record('alias gemini-b created (same upstream, weight 200)', (await alias('gemini-b', providerModel, { usage_weight: 200 })).status === 201);
record('alias gemini-retired created', (await alias('gemini-retired', 'gemini-2.5-flash-lite')).status === 201);

const user = await login('live-check-user');
await env.USER_QUOTA.get('live-check-user').fetch(new Request('https://quota.internal/plan', { method: 'POST', body: JSON.stringify({ version: 1, session: 200, weekly: 2000 }) }));
const op = () => 'live-check-' + crypto.randomUUID();
const prompt = 'Reply with the single word: ok';
const gen = async (code, path = '/v1/ai/generate') => { const id = op(); return user(path, { model_code: code, input: prompt, operation_id: id }, { 'idempotency-key': id }); };

const models = await (await user('/v1/models')).json();
record('user model list shows configured aliases', models.items.length === 3, models.items.map(m => m.model_code).join(','));
const a = await gen('gemini-a');
const aBody = await a.json();
record('non-streaming generation', a.status === 200 && typeof aBody.text === 'string', `status=${a.status} total_tokens=${aBody.usage?.total_tokens} billed=${aBody.usage?.billed_units}`);
const b = await gen('gemini-b');
const bBody = await b.json();
record('weighted alias bills 2x provider tokens', b.status === 200 && bBody.usage.billed_units === bBody.usage.total_tokens * 2, `tokens=${bBody.usage?.total_tokens} billed=${bBody.usage?.billed_units}`);
const s = await gen('gemini-a', '/v1/ai/stream');
const text = await s.text();
const frames = text.split('\n\n').filter(Boolean).map(chunk => JSON.parse(chunk.slice(6)));
record('streaming generation (SSE start/delta/end)', s.status === 200 && frames[0]?.type === 'start' && frames.at(-1)?.type === 'end',
  `frames=${frames.map(f => f.type).join(',')}`);
const facts = sqlite.prepare("SELECT model_code, result, total_tokens, billed_units FROM ai_usage_facts ORDER BY recorded_at").all();
record('token accounting recorded for each request', facts.length === 3 && facts.every(f => f.result === 'succeeded' && f.total_tokens > 0),
  facts.map(f => `${f.model_code}:${f.total_tokens}/${f.billed_units}`).join(' '));
record('aliases on one upstream model share one limiter', env.PROVIDER_RATE.objects.size === 1);
const retired = await gen('gemini-retired');
const retiredBody = await retired.json();
const retiredFact = sqlite.prepare("SELECT result, billed_units FROM ai_usage_facts WHERE model_code='gemini-retired'").get();
record('provider error (retired model) is mapped and not billed', retired.status === 503 && retiredFact?.result === 'failed' && retiredFact.billed_units === 0,
  `status=${retired.status} code=${retiredBody.code}`);
// Quota enforcement: keep generating until the 5-hour allowance (200 units, 64 reserved per request) refuses admission.
let refused = null;
for (let i = 0; i < 12 && !refused; i++) { const r = await gen('gemini-b'); if (r.status !== 200) refused = { status: r.status, body: await r.json() }; else await r.json(); }
record('quota enforcement refuses admission when the allowance is exhausted', refused !== null && refused.status === 429 && refused.body.code === 'quota_exhausted', refused ? `status=${refused.status} code=${refused.body.code}` : 'never refused');
const snapshot = await (await env.USER_QUOTA.get('live-check-user').fetch(new Request('https://quota.internal/snapshot', { method: 'POST', body: '{}' }))).json();
record('quota snapshot reflects settled usage', snapshot.session?.remaining_percent < 100, `session_remaining=${snapshot.session?.remaining_percent}% resets_at=${snapshot.session?.resets_at}`);
const failed = results.filter(r => !r.pass).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
