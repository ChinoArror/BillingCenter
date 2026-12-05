import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index.mjs';
import { runRetirementJobs } from '../src/product-lifecycle.mjs';

// Real Worker + all migrations; Stripe is simulated at the HTTPS boundary (global fetch).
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

function fakeStripe() {
  const state = { products: new Map(), prices: new Map(), keys: new Map(), calls: [], failNextProduct: false };
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    assert.equal(url.origin, 'https://api.stripe.com');
    const path = url.pathname.replace('/v1/', '');
    const form = init.body ? Object.fromEntries(new URLSearchParams(init.body)) : null;
    const key = init.headers?.['Idempotency-Key'];
    state.calls.push([init.method ?? 'GET', path, key]);
    if (key && state.keys.has(key)) return Response.json(state.keys.get(key));
    let result;
    if (path === 'account') result = { id: 'acct_fixture' };
    else if (path === 'products' && form) {
      if (state.failNextProduct) { state.failNextProduct = false; return new Response('{}', { status: 500 }); }
      result = { id: 'prod_' + (state.products.size + 1), active: true, metadata: { aryuki_service: form['metadata[aryuki_service]'], aryuki_product_id: form['metadata[aryuki_product_id]'] } };
      state.products.set(result.id, result);
    } else if (path === 'prices' && form) {
      result = { id: 'price_' + (state.prices.size + 1), active: true, product: form.product, currency: form.currency, unit_amount: Number(form.unit_amount) };
      state.prices.set(result.id, result);
    } else if (path === 'prices' && !form) {
      result = { data: [...state.prices.values()].filter(item => item.product === url.searchParams.get('product')), has_more: false };
    } else if (/^prices\/price_/.test(path)) { const price = state.prices.get(path.slice(7)); price.active = form.active === 'true'; result = price; }
    else if (/^products\/prod_/.test(path)) { const product = state.products.get(path.slice(9)); product.active = form.active === 'true'; result = product; }
    else return new Response('{}', { status: 404 });
    if (key) state.keys.set(key, result);
    return Response.json(result);
  };
  state.restore = () => { globalThis.fetch = original; };
  return state;
}

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(file, dir), 'utf8'));
  sqlite.exec(`INSERT INTO registered_apps (app_id,registry_version,access_model,status) VALUES ('notes',1,'lifetime','active');
    INSERT INTO products (product_id,app_id,name,kind,generation,state) VALUES ('lifetime_notes','notes','Notes','lifetime_access',1,'draft');
    INSERT INTO app_catalog_configuration_tasks (app_id,task_type,revision,state) VALUES ('notes','lifetime',1,'configuration_required');
    INSERT INTO billing_platform_owner (user_uuid) VALUES ('admin');`);
  const tokens = new Map();
  let n = 0;
  const env = {
    AUTH_BROWSER_ORIGIN: accounts, AUTH_SERVER_ORIGIN: accounts, STRIPE_ACCOUNT_ID: 'acct_fixture', STRIPE_WEBHOOK_MODE: 'test',
    STRIPE_SECRET_KEY: 'sk_test_fixture', BILLING_BFF_KEY: 'isolated-fixture-billing-bff-sealing-key',
    BILLING_AUTH_SERVICE_TOKEN: 'isolated-fixture-billing-service-token', DB: d1(sqlite),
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
    return (path, body) => call(path, body === undefined ? { headers: { cookie } }
      : { method: 'POST', body: JSON.stringify(body), headers: { cookie, origin: billing, 'content-type': 'application/json' } });
  }
  return { sqlite, env, call, login };
}

test('lifetime provisioning needs an owner default price, is idempotent, and recovers from a failed Stripe call', async () => {
  const stripe = fakeStripe();
  const f = fixture();
  try {
    const admin = await f.login('admin');
    // The owner-confirmed default (HKD 200, one-time) is seeded by migration 0020.
    const seeded = await (await admin('/v1/admin/catalog/default-price')).json();
    assert.deepEqual({ v: seeded.current.version, c: seeded.current.currency, a: seeded.current.unit_amount }, { v: 1, c: 'hkd', a: 20000 });
    f.sqlite.exec('DELETE FROM default_lifetime_prices');
    let result = await admin('/v1/admin/catalog/lifecycle/lifetime_notes/provision', { reason: 'Open sales' });
    assert.equal((await result.json()).state, 'configuration_required');
    assert.equal((await admin('/v1/admin/catalog/default-price', { currency: 'usd', unit_amount: 1000, tax_behavior: 'unspecified', reason: 'x1x', expected_version: 0 })).status, 400);
    assert.equal((await admin('/v1/admin/catalog/default-price', { currency: 'hkd', unit_amount: 9900, tax_behavior: 'unspecified', reason: 'Initial price', expected_version: 0 })).status, 201);
    assert.equal((await admin('/v1/admin/catalog/default-price', { currency: 'hkd', unit_amount: 9900, tax_behavior: 'unspecified', reason: 'Stale', expected_version: 0 })).status, 409);
    stripe.failNextProduct = true;
    result = await admin('/v1/admin/catalog/lifecycle/lifetime_notes/provision', { reason: 'Open sales' });
    assert.equal(result.status, 503);
    result = await admin('/v1/admin/catalog/lifecycle/lifetime_notes/provision', { reason: 'Retry sales' });
    assert.equal((await result.json()).state, 'completed');
    assert.equal(stripe.products.size, 1);
    assert.equal(stripe.prices.size, 1);
    // Repeating provisioning creates nothing new.
    await admin('/v1/admin/catalog/lifecycle/lifetime_notes/provision', { reason: 'Again' });
    assert.equal(stripe.products.size, 1);
    assert.equal(stripe.prices.size, 1);
    const product = f.sqlite.prepare("SELECT state FROM products WHERE product_id='lifetime_notes'").get();
    assert.equal(product.state, 'live');
    const catalog = await (await f.call('/v1/catalog')).json();
    assert.equal(catalog.items.length, 1);
    assert.equal(f.sqlite.prepare("SELECT state FROM app_catalog_configuration_tasks WHERE app_id='notes'").get().state, 'retired');
    // Ordinary users cannot change prices.
    const user = await f.login('user-z');
    assert.equal((await user('/v1/admin/catalog/default-price', { currency: 'hkd', unit_amount: 1, tax_behavior: 'unspecified', reason: 'hack', expected_version: 1 })).status, 403);
  } finally { stripe.restore(); f.sqlite.close(); }
});

test('retirement delists immediately, restores within 15 days, and the cron archives Stripe objects after the window', async () => {
  const stripe = fakeStripe();
  const f = fixture();
  try {
    const admin = await f.login('admin');
    await admin('/v1/admin/catalog/default-price', { currency: 'hkd', unit_amount: 9900, tax_behavior: 'unspecified', reason: 'Initial price', expected_version: 0 });
    await admin('/v1/admin/catalog/lifecycle/lifetime_notes/provision', { reason: 'Open sales' });
    let response = await admin('/v1/admin/catalog/lifecycle/lifetime_notes/retire', { reason: 'Product paused' });
    assert.equal(response.status, 200);
    assert.equal((await (await f.call('/v1/catalog')).json()).items.length, 0);
    response = await admin('/v1/admin/catalog/lifecycle/lifetime_notes/restore', { reason: 'Changed our mind' });
    assert.equal((await response.json()).state, 'live');
    assert.equal((await (await f.call('/v1/catalog')).json()).items.length, 1);
    await admin('/v1/admin/catalog/lifecycle/lifetime_notes/retire', { reason: 'Final retirement' });
    // Not yet due: nothing happens.
    await runRetirementJobs(f.env);
    assert.equal([...stripe.products.values()][0].active, true);
    f.sqlite.exec('UPDATE product_retirement_jobs SET retire_after = unixepoch() - 1');
    await runRetirementJobs(f.env);
    assert.equal([...stripe.products.values()][0].active, false);
    assert.ok([...stripe.prices.values()].every(price => !price.active));
    assert.equal(f.sqlite.prepare("SELECT state FROM products WHERE product_id='lifetime_notes'").get().state, 'archived');
    assert.equal((await admin('/v1/admin/catalog/lifecycle/lifetime_notes/restore', { reason: 'Too late' })).status, 409);
    const list = await (await admin('/v1/admin/catalog/lifecycle')).json();
    assert.equal(list.items[0].retirement_state, 'archived');
    const actions = f.sqlite.prepare('SELECT action FROM billing_admin_audit ORDER BY recorded_at').all().map(row => row.action);
    assert.ok(actions.includes('catalog.retire') && actions.includes('catalog.restore'));
  } finally { stripe.restore(); f.sqlite.close(); }
});

test('per-App lifetime overrides and sale control never rewrite existing prices or orders', async () => {
  const stripe = fakeStripe();
  const f = fixture();
  try {
    const admin = await f.login('admin');
    let result = await admin('/v1/admin/catalog/lifecycle/lifetime_notes/provision', { reason: 'Open sales' });
    assert.equal((await result.json()).state, 'completed');
    assert.equal([...stripe.prices.values()][0].unit_amount, 20000, 'seeded default HKD 200');
    // A new platform default does not touch the live product.
    assert.equal((await admin('/v1/admin/catalog/default-price', { currency: 'hkd', unit_amount: 25000, tax_behavior: 'unspecified', reason: 'New default', expected_version: 1 })).status, 201);
    assert.equal(f.sqlite.prepare("SELECT unit_amount FROM prices WHERE active=1").get().unit_amount, 20000);
    // An App override applies when the administrator re-provisions, as a new price version.
    assert.equal((await admin('/v1/admin/catalog/lifetime-overrides', { app_id: 'notes', currency: 'hkd', unit_amount: 15000, tax_behavior: 'unspecified', reason: 'Launch price', expected_version: 0 })).status, 201);
    assert.equal((await admin('/v1/admin/catalog/lifetime-overrides', { app_id: 'notes', currency: 'hkd', unit_amount: 15000, tax_behavior: 'unspecified', reason: 'Stale', expected_version: 0 })).status, 409);
    const list = await (await admin('/v1/admin/catalog/lifecycle')).json();
    assert.equal(list.items[0].effective_price.unit_amount, 15000);
    assert.equal(list.items[0].active_price.unit_amount, 20000);
    await admin('/v1/admin/catalog/lifecycle/lifetime_notes/provision', { reason: 'Apply override' });
    const rows = f.sqlite.prepare("SELECT version, unit_amount, active, pricing_ref FROM prices ORDER BY version").all().map(row => ({ ...row }));
    assert.deepEqual(rows, [{ version: 1, unit_amount: 20000, active: 0, pricing_ref: 'default:v1' }, { version: 2, unit_amount: 15000, active: 1, pricing_ref: 'override:notes:v1' }]);
    // Clearing the override falls back to the current default on the next provisioning.
    assert.equal((await admin('/v1/admin/catalog/lifetime-overrides', { app_id: 'notes', unit_amount: null, reason: 'End launch price', expected_version: 1 })).status, 201);
    await admin('/v1/admin/catalog/lifecycle/lifetime_notes/provision', { reason: 'Back to default' });
    assert.equal(f.sqlite.prepare("SELECT unit_amount FROM prices WHERE active=1").get().unit_amount, 25000);
    // Sale control hides the offer from the public catalog and reopens it.
    assert.equal((await f.call('/v1/catalog').then(r => r.json())).items.length, 1);
    assert.equal((await admin('/v1/admin/catalog/lifecycle/lifetime_notes/sale', { enabled: false, reason: 'Pause sales' })).status, 200);
    assert.equal((await f.call('/v1/catalog').then(r => r.json())).items.length, 0);
    await admin('/v1/admin/catalog/lifecycle/lifetime_notes/sale', { enabled: true, reason: 'Resume sales' });
    assert.equal((await f.call('/v1/catalog').then(r => r.json())).items.length, 1);
    const user = await f.login('user-z');
    assert.equal((await user('/v1/admin/catalog/lifetime-overrides', { app_id: 'notes', currency: 'hkd', unit_amount: 1, tax_behavior: 'unspecified', reason: 'hack', expected_version: 2 })).status, 403);
  } finally { stripe.restore(); f.sqlite.close(); }
});
