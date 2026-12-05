// Local UI preview: runs the real Billing Worker handler on http://localhost with an isolated in-memory D1
// (all migrations), a real UserQuota durable object backed by node:sqlite, the built public/ assets, and a
// synthetic AuthCenter that signs in a chosen fixture subject. Nothing here talks to production services.
//
//   npm run build:ui && node scripts/local-preview.mjs [port]
//   open http://localhost:8787/preview/login?as=admin   (or ?as=preview-user)
import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.mjs';
import { UserQuota } from '../src/quota/user-quota.mjs';
import { ProviderRate } from '../src/ai/provider-rate.mjs';
import { projectQuota } from '../src/quota/project.mjs';

const port = Number(process.argv[2] || 8787);
// Optional: --gemini-key-file <path> reads GEMINI_API_KEY from a local KEY=value file (never printed), for live provider checks.
const keyFileIndex = process.argv.indexOf('--gemini-key-file');
if (keyFileIndex > 0 && !process.env.GEMINI_API_KEY) {
  const line = readFileSync(process.argv[keyFileIndex + 1], 'utf8').split(/\r?\n/).find(entry => /^\s*GEMINI_API_KEY\s*=/.test(entry));
  if (line) process.env.GEMINI_API_KEY = line.replace(/^\s*GEMINI_API_KEY\s*=\s*/, '').trim().replace(/;$/, '');
}
const origin = `http://localhost:${port}`;
const publicDir = new URL('../public/', import.meta.url);

function d1(sqlite) {
  const statement = (sql, args = []) => ({
    sql, args,
    bind(...values) { return statement(sql, values); },
    async first() { return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { return { results: sqlite.prepare(sql).all(...args) }; },
    async run() { return { meta: sqlite.prepare(sql).run(...args) }; },
  });
  return {
    prepare: sql => statement(sql),
    async batch(list) {
      sqlite.exec('BEGIN');
      try { const out = list.map(item => ({ meta: sqlite.prepare(item.sql).run(...item.args) })); sqlite.exec('COMMIT'); return out; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
}

function namespace(Class) {
  const objects = new Map();
  return { idFromName: name => name, get(name) {
    if (!objects.has(name)) {
      const db = new DatabaseSync(':memory:');
      const storage = { sql: { exec(query, ...values) { const prepared = db.prepare(query); return { toArray: () => /^\s*(select|with)/i.test(query) ? prepared.all(...values) : (prepared.run(...values), []) }; } },
        transactionSync(work) { db.exec('BEGIN'); try { const r = work(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
      objects.set(name, new Class({ storage }));
    }
    return objects.get(name);
  } };
}
const quotaNamespace = namespace(UserQuota);

// Simulated Stripe (test mode) so catalog, lifetime and subscription flows can be exercised locally.
// Every other host (for example the Gemini API when GEMINI_API_KEY is set) passes through.
const realFetch = globalThis.fetch;
const stripe = { products: new Map(), prices: new Map(), keys: new Map(), customers: 0, sessions: 0 };
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.origin !== 'https://api.stripe.com') return realFetch(input, init);
  const path = url.pathname.replace('/v1/', '');
  const form = init.body ? Object.fromEntries(new URLSearchParams(init.body)) : null;
  const key = init.headers?.['Idempotency-Key'];
  if (key && stripe.keys.has(key)) return Response.json(stripe.keys.get(key));
  let out;
  if (path === 'account') out = { id: 'acct_preview' };
  else if (path === 'products' && form) { out = { id: 'prod_preview' + (stripe.products.size + 1), active: true, metadata: { aryuki_service: 'billing', aryuki_product_id: form['metadata[aryuki_product_id]'] } }; stripe.products.set(out.id, out); }
  else if (path === 'prices' && form) { out = { id: 'price_preview' + (stripe.prices.size + 1), active: true, product: form.product, currency: form.currency, unit_amount: Number(form.unit_amount), recurring: form['recurring[interval]'] ? { interval: form['recurring[interval]'] } : null }; stripe.prices.set(out.id, out); }
  else if (/^prices\/price_/.test(path)) { out = stripe.prices.get(path.slice(7)); out.active = form.active === 'true'; }
  else if (/^products\/prod_/.test(path)) { out = stripe.products.get(path.slice(9)); out.active = form.active === 'true'; }
  else if (path === 'customers' && form) out = { object: 'customer', id: 'cus_preview' + (++stripe.customers), livemode: false, metadata: { aryuki_customer_id: form['metadata[aryuki_customer_id]'] } };
  else return new Response('{}', { status: 404 });
  if (key) stripe.keys.set(key, out);
  return Response.json(out);
};

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webp': 'image/webp' };
const assets = {
  async fetch(request) {
    const path = normalize(decodeURIComponent(new URL(request.url).pathname)).replace(/^[\\/]+/, '');
    const file = join(publicDir.pathname.replace(/^\/([A-Za-z]:)/, '$1'), path);
    if (path.includes('..') || !existsSync(file)) return new Response('Not found', { status: 404 });
    return new Response(readFileSync(file), { headers: { 'content-type': types[extname(file)] ?? 'application/octet-stream' } });
  },
};

const sqlite = new DatabaseSync(':memory:');
const dir = new URL('../migrations/', import.meta.url);
for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(file, dir), 'utf8'));

const sessions = new Map();
let counter = 0;
let pendingSubject = 'preview-user';
const env = {
  RELEASE_MODE: 'local', AUTH_BROWSER_ORIGIN: 'https://accounts.preview.invalid', AUTH_SERVER_ORIGIN: 'https://accounts.preview.invalid',
  BILLING_BFF_KEY: 'local-preview-only-billing-bff-sealing-key', BILLING_AUTH_SERVICE_TOKEN: 'local-preview-only-service-token',
  SIGNUP_GIFTS_ENABLED: 'true', SIGNUP_GIFT_SERVICE_TOKEN: 'local-preview-only-signup-gift-token-000000',
  DB: d1(sqlite), USER_QUOTA: quotaNamespace, ASSETS: assets, PROVIDER_RATE: namespace(ProviderRate),
  STRIPE_ACCOUNT_ID: 'acct_preview', STRIPE_WEBHOOK_MODE: 'test', STRIPE_SECRET_KEY: 'sk_test_preview_simulated', STRIPE_CHECKOUT_ENABLED: 'true',
  AI_GATEWAY_ENABLED: 'true', GEMINI_PROJECT_CODE: 'gemini-primary', ...(process.env.GEMINI_API_KEY ? { GEMINI_API_KEY: process.env.GEMINI_API_KEY } : {}),
  AUTH_SERVICE: { async fetch(request) {
    const path = new URL(request.url).pathname;
    const body = await request.json().catch(() => ({}));
    if (path.endsWith('/token')) {
      const token = 'preview-access-' + (++counter);
      sessions.set(token, pendingSubject);
      return Response.json({ access_token: token, refresh_token: 'preview-refresh-' + counter, expires_in: 900, token_type: 'Bearer', sid: 'preview-grant-' + counter });
    }
    if (path.endsWith('/revoke')) return new Response(null, { status: 204 });
    if (path.endsWith('/billing-profile')) {
      const sub = sessions.get(request.headers.get('authorization')?.slice(7));
      return sub ? Response.json({ sub, username: sub, display_name: sub === 'admin' ? 'Admin' : 'Preview User', avatar: false }) : Response.json({}, { status: 401 });
    }
    const sub = sessions.get(request.headers.get('authorization')?.slice(7));
    if (!sub || body.client_id !== 'billing') return Response.json({ code: 'invalid_token' }, { status: 401 });
    return Response.json({ active: true, sub, client_id: 'billing', sid: 'preview-grant',
      ...(sub === 'admin' ? { identity_type: 'admin', authenticated_at: Math.floor(Date.now() / 1000) } : {}) });
  } },
};

// Synthetic seed data (fixture names only).
const now = Math.floor(Date.now() / 1000);
sqlite.exec(`INSERT INTO registered_apps (app_id,registry_version,access_model,status) VALUES
  ('notes',1,'lifetime','active'),('render',1,'lifetime','active'),('billing',1,'free','active'),('open',1,'free','active'),('studio',1,'subscription','active')`);
sqlite.exec(`INSERT INTO products (product_id,app_id,name,kind,generation,state) VALUES ('lifetime_notes','notes','Notes','lifetime_access',1,'draft'),('lifetime_render','render','Render','lifetime_access',1,'draft')`);
// Synthetic AI pool, aliases and usage (fixture values only).
sqlite.prepare(`INSERT INTO ai_provider_limits (project_code,provider_model,rate_rpm,rate_tpm,rate_rpd,concurrency,daily_token_cap,updated_by,updated_at)
  VALUES ('gemini-primary','gemini-3.5-flash-lite',30,200000,1000,4,2000000,'admin',?)`).run(now);
sqlite.prepare(`INSERT INTO ai_models (model_code,label,project_code,provider_model,max_input_bytes,max_output_tokens,reserve_units,enabled,usage_weight,version,updated_by,updated_at)
  VALUES ('gemini-a','Gemini A','gemini-primary','gemini-3.5-flash-lite',16384,2048,20000,1,100,1,'admin',?),
         ('gemini-b','Gemini B','gemini-primary','gemini-3.5-flash-lite',16384,2048,40000,1,200,1,'admin',?)`).run(now, now);
for (const [i, model, result, tokens] of [[1,'gemini-a','succeeded',9],[2,'gemini-b','succeeded',9],[3,'gemini-a','succeeded',9],[4,'gemini-b','failed',null]]) {
  sqlite.prepare(`INSERT INTO ai_usage_facts (app_id,user_uuid,operation_id,model_code,recorded_at,result,input_tokens,output_tokens,total_tokens,billed_units)
    VALUES ('billing','preview-user',?,?,?,?,?,?,?,?)`).run('preview-op-' + i, model, now - i * 60, result, tokens && 8, tokens && 1, tokens, tokens === null ? 0 : model === 'gemini-b' ? tokens * 2 : tokens);
}
sqlite.exec("INSERT INTO billing_platform_owner (user_uuid) VALUES ('admin')");
sqlite.prepare(`INSERT INTO signup_gift_campaigns (campaign_id,version,capacity,enabled,benefits_json,label,updated_at,updated_by)
  VALUES ('launch-preview',1,50,1,'{"lifetime_app_ids":["notes"]}','Launch preview',?, 'admin')`).run(now);
sqlite.prepare(`INSERT INTO resource_meters (app_id,meter_code,version,display_name,unit,meter_kind,included_quantity,reservation_ttl_seconds,state,updated_by,updated_at)
  VALUES ('notes','exports',1,'PDF exports','export','consumable',20,900,'active','admin',?)`).run(now);

async function seed() {
  const call = (path, init) => worker.fetch(new Request(origin + path, init), env);
  // Sign in the fixture admin through the real BFF flow to issue the seed gift.
  pendingSubject = 'admin';
  const start = await call('/auth/login?return_to=%2Fdash');
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const done = await call('/auth/callback?' + new URLSearchParams({ code: 'preview-code-0123456789', state }), { headers: { cookie: start.headers.get('set-cookie').split(';')[0] } });
  const cookie = done.headers.getSetCookie().find(line => line.startsWith('__Host-billing_session=')).split(';')[0];
  const admin = (path, body) => call(path, { method: 'POST', body: JSON.stringify(body), headers: { cookie, origin, 'content-type': 'application/json' } });
  const quota = quotaNamespace.get('preview-user');
  const send = (route, body) => quota.fetch(new Request('https://quota.internal/' + route, { method: 'POST', body: JSON.stringify(body) }));
  await send('plan', { version: 1, session: 1000, weekly: 10000 });
  await send('admit', { id: 'preview-job-1', units: 420 });
  await send('settle', { id: 'preview-job-1', actual: 420 });
  await admin('/v1/admin/gifts', { user_uuid: 'preview-user', command_key: 'preview-gift-0001', reason: 'Preview seed',
    components: [{ kind: 'lifetime_apps', app_ids: ['render'] }, { kind: 'credits', units: 300, expires_at: null }, { kind: 'reset_cards', reset_kind: 'session', count: 2, expires_at: null }] });
  await projectQuota(env, 'preview-user');
  // Lifetime products at the seeded HKD 200 default; a subscription offering prepared through the admin API.
  await admin('/v1/admin/catalog/lifecycle/lifetime_notes/provision', { reason: 'Preview: put on sale' });
  await admin('/v1/admin/catalog/lifetime-overrides', { app_id: 'render', currency: 'hkd', unit_amount: 15000, tax_behavior: 'unspecified', reason: 'Preview override', expected_version: 0 });
  await admin('/v1/admin/catalog/lifecycle/lifetime_render/provision', { reason: 'Preview: put on sale' });
  await admin('/v1/admin/subscription-plans', { plan_id: 'studio-pro', app_id: 'studio', plan_code: 'pro', name: 'Studio Pro', description: 'Synthetic preview plan',
    grace_days: 3, entitlement: { ai_tier: 'pro', features: ['Priority rendering'] }, reason: 'Preview plan', expected_version: 0 });
  await admin('/v1/admin/subscription-plans/studio-pro/prices', { interval: 'month', currency: 'hkd', unit_amount: 3800, tax_behavior: 'unspecified', enabled: true, reason: 'Preview price', expected_version: 0 });
  await admin('/v1/admin/subscription-plans/studio-pro/prices', { interval: 'year', currency: 'hkd', unit_amount: 38000, tax_behavior: 'unspecified', enabled: true, reason: 'Preview price', expected_version: 0 });
  await admin('/v1/admin/subscription-plans/studio-pro/state', { state: 'active', reason: 'Preview: on sale' });
  await admin('/v1/admin/subscription-plans', { plan_id: 'studio-team', app_id: 'studio', plan_code: 'team', name: 'Studio Team', description: 'Draft preview plan',
    grace_days: 3, reason: 'Preview draft', expected_version: 0 });
  // Synthetic subscription for preview-user so /user/preview-user/subscriptions has a row (no real Stripe objects).
  const now = Math.floor(Date.now() / 1000);
  sqlite.prepare(`INSERT INTO orders (order_id, stripe_account, stripe_mode, user_uuid, operation_id, request_fingerprint, product_id, product_generation,
      price_code, price_version, stripe_price_id, app_id, quantity, currency, unit_amount, checkout_state, created_at, updated_at, order_kind, plan_id, stripe_subscription_id)
    SELECT 'ord_preview_sub', r.stripe_account, r.stripe_mode, 'preview-user', 'preview-sub-op', 'preview', p.product_id, p.generation, r.price_code, r.version,
      r.stripe_price_id, 'studio', 1, r.currency, r.unit_amount, 'complete', ?, ?, 'subscription', 'studio-pro', 'sub_preview1'
    FROM prices r JOIN products p ON p.product_id = r.product_id WHERE r.price_code = 'sub-studio-pro-month' ORDER BY r.version DESC LIMIT 1`).run(now, now);
  sqlite.prepare(`INSERT INTO subscriptions (stripe_account, stripe_mode, stripe_subscription_id, order_id, user_uuid, app_id, plan_id, stripe_customer_id,
      stripe_price_id, status, current_period_end, cancel_at_period_end, provider_updated_at, updated_at)
    SELECT stripe_account, stripe_mode, 'sub_preview1', order_id, user_uuid, app_id, plan_id, 'cus_preview_sub', stripe_price_id, 'active', ?, 0, ?, ?
    FROM orders WHERE order_id = 'ord_preview_sub'`).run(now + 30 * 86400, now, now);
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    if (url.pathname === '/preview/login') {
      // Synthetic AuthCenter: start the real BFF login, approve immediately, return to the real callback.
      pendingSubject = url.searchParams.get('as') === 'admin' ? 'admin' : 'preview-user';
      const start = await worker.fetch(new Request(origin + '/auth/login?return_to=' + encodeURIComponent(pendingSubject === 'admin' ? '/dash' : '/user/preview-user')), env);
      const state = new URL(start.headers.get('location')).searchParams.get('state');
      res.writeHead(302, { location: `/auth/callback?code=preview-code-${Date.now()}&state=${encodeURIComponent(state)}`, 'set-cookie': start.headers.getSetCookie() });
      return res.end();
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(url, { method: req.method, headers: Object.entries(req.headers).filter(([, v]) => typeof v === 'string'),
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
    const response = await worker.fetch(request, env, { waitUntil() {}, passThroughOnException() {} });
    const headers = {};
    response.headers.forEach((value, key) => { if (key !== 'set-cookie') headers[key] = value; });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) headers['set-cookie'] = cookies;
    res.writeHead(response.status, headers);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Preview error: ' + (error?.message ?? error));
  }
}).listen(port, async () => {
  await seed();
  console.log(`Billing local preview on ${origin} (synthetic data). Sign in: ${origin}/preview/login?as=admin`);
});
