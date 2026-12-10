import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index.mjs';
import { drainStripeInbox } from '../src/stripe/reconcile.mjs';
import { subscriptionEventObject } from '../src/subscriptions.mjs';

// Real Worker + all migrations; Stripe is simulated at the HTTPS boundary (global fetch). Amounts are fixtures.
const billing = 'https://billing.example.invalid';
const accounts = 'https://accounts.example.invalid';
const DAY = 86400;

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
  const s = { products: new Map(), prices: new Map(), sessions: new Map(), subscriptions: new Map(), invoices: new Map(), keys: new Map(), customers: 0 };
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    assert.equal(url.origin, 'https://api.stripe.com');
    const path = url.pathname.replace('/v1/', '');
    const form = init.body ? Object.fromEntries(new URLSearchParams(init.body)) : null;
    const key = init.headers?.['Idempotency-Key'];
    if (key && s.keys.has(key)) return Response.json(s.keys.get(key));
    let result;
    if (path === 'account') result = { id: 'acct_fixture' };
    else if (path === 'customers' && form) result = { object: 'customer', id: 'cus_' + (++s.customers), livemode: false, metadata: { aryuki_customer_id: form['metadata[aryuki_customer_id]'] } };
    else if (path === 'products' && form) {
      result = { id: 'prod_' + (s.products.size + 1), active: true, name: form.name, metadata: { aryuki_service: 'billing', aryuki_product_id: form['metadata[aryuki_product_id]'] } };
      s.products.set(result.id, result);
    } else if (path === 'prices' && form) {
      result = { id: 'price_' + (s.prices.size + 1), active: true, product: form.product, currency: form.currency, unit_amount: Number(form.unit_amount),
        recurring: form['recurring[interval]'] ? { interval: form['recurring[interval]'] } : null };
      s.prices.set(result.id, result);
    } else if (/^prices\/price_/.test(path)) { const price = s.prices.get(path.slice(7)); price.active = form.active === 'true'; result = price; }
    else if (/^products\/prod_/.test(path)) { const product = s.products.get(path.slice(9)); product.active = form.active === 'true'; result = product; }
    else if (path === 'checkout/sessions' && form) {
      const price = s.prices.get(form['line_items[0][price]']);
      const id = 'cs_' + (s.sessions.size + 1);
      result = { object: 'checkout.session', id, mode: form.mode, status: 'open', livemode: false, url: 'https://checkout.stripe.com/c/pay/' + id,
        customer: form.customer, client_reference_id: form.client_reference_id, currency: price.currency, amount_total: price.unit_amount,
        metadata: { aryuki_service: form['metadata[aryuki_service]'], aryuki_order_id: form['metadata[aryuki_order_id]'] },
        subscription_metadata: { aryuki_service: form['subscription_data[metadata][aryuki_service]'],
          aryuki_order_id: form['subscription_data[metadata][aryuki_order_id]'], aryuki_plan_id: form['subscription_data[metadata][aryuki_plan_id]'] },
        line_items: { has_more: false, data: [{ price: { id: price.id }, quantity: 1 }] } };
      s.sessions.set(id, result);
    } else if (/^checkout\/sessions\/cs_/.test(path)) result = s.sessions.get(path.slice(18));
    else if (/^subscriptions\/sub_/.test(path) && form?.['items[0][price]']) {
      // A plan change: the item moves to the new price; with always_invoice the difference is invoiced and paid now.
      const sub = s.subscriptions.get(path.slice(14));
      const from = s.prices.get(sub.items.data[0].price.id); const to = s.prices.get(form['items[0][price]']);
      sub.items.data[0].price = { id: to.id };
      s.changes = [...(s.changes ?? []), { subscription: sub.id, price: to.id, proration: form.proration_behavior, payment: form.payment_behavior }];
      if (form.proration_behavior === 'always_invoice') {
        const id = 'in_change_' + s.changes.length;
        const start = Math.floor(Date.now() / 1000);
        s.invoices.set(id, { object: 'invoice', id, livemode: false, status: 'paid', currency: 'hkd', parent: { subscription_details: { subscription: sub.id } },
          lines: { has_more: false, data: [
            { id: 'il_' + id + '_credit', amount: -from.unit_amount, pricing: { price_details: { price: from.id } }, period: { start, end: sub.items.data[0].current_period_end } },
            { id: 'il_' + id, amount: to.unit_amount, pricing: { price_details: { price: to.id } }, period: { start, end: sub.items.data[0].current_period_end } }] } });
        sub.latest_invoice = id;
      }
      result = sub;
    }
    else if (/^subscriptions\/sub_/.test(path)) result = s.subscriptions.get(path.slice(14));
    else if (/^invoices\/in_/.test(path)) result = s.invoices.get(path.slice(9));
    else return new Response('{}', { status: 404 });
    if (!result) return new Response('{}', { status: 404 });
    if (key) s.keys.set(key, result);
    return Response.json(result);
  };
  // Provider-side completion of a subscription Checkout: subscription + first paid invoice.
  s.complete = (sessionId, start) => {
    const session = s.sessions.get(sessionId);
    const subId = 'sub_' + (s.subscriptions.size + 1);
    const priceId = session.line_items.data[0].price.id;
    s.subscriptions.set(subId, { object: 'subscription', id: subId, livemode: false, customer: session.customer, status: 'active', created: start,
      metadata: session.subscription_metadata, cancel_at_period_end: false, latest_invoice: 'in_' + subId,
      items: { data: [{ id: 'si_' + subId, price: { id: priceId }, current_period_end: start + 30 * DAY }] } });
    s.invoice('in_' + subId, subId, priceId, start, session.amount_total);
    Object.assign(session, { status: 'complete', payment_status: 'paid', subscription: subId });
    return subId;
  };
  s.invoice = (id, subId, priceId, start, amount) => s.invoices.set(id, { object: 'invoice', id, livemode: false, status: 'paid', currency: 'hkd',
    parent: { subscription_details: { subscription: subId } },
    lines: { has_more: false, data: [{ id: 'il_' + id, amount, pricing: { price_details: { price: priceId } }, period: { start, end: start + 30 * DAY } }] } });
  s.restore = () => { globalThis.fetch = original; };
  return s;
}

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(file, dir), 'utf8'));
  sqlite.exec(`INSERT OR IGNORE INTO registered_apps (app_id,registry_version,access_model,status) VALUES ('render',1,'subscription','active'),('notes',1,'lifetime','active');
    INSERT INTO billing_platform_owner (user_uuid) VALUES ('admin');`);
  const tokens = new Map();
  let n = 0;
  const env = {
    AUTH_BROWSER_ORIGIN: accounts, AUTH_SERVER_ORIGIN: accounts, STRIPE_ACCOUNT_ID: 'acct_fixture', STRIPE_WEBHOOK_MODE: 'test',
    STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_CHECKOUT_ENABLED: 'true', BILLING_BFF_KEY: 'isolated-fixture-billing-bff-sealing-key',
    BILLING_AUTH_SERVICE_TOKEN: 'isolated-fixture-billing-service-token', DB: d1(sqlite),
    AUTH_SERVICE: { async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/token')) { const t = 'access-' + (++n); tokens.set(t, env.subject); return Response.json({ access_token: t, refresh_token: 'r' + n, expires_in: 900, token_type: 'Bearer' }); }
      const sub = tokens.get(request.headers.get('authorization')?.slice(7));
      return sub ? Response.json({ active: true, sub, client_id: 'billing', sid: 'grant-session-1', ...(sub === 'admin' ? { identity_type: 'admin', authenticated_at: Math.floor(Date.now() / 1000) - (env.authAge ?? 0) } : {}) }) : Response.json({}, { status: 401 });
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
  let events = 0;
  const deliver = (type, objectId) => sqlite.prepare(`INSERT INTO stripe_events (account,mode,event_id,event_type,stripe_object_id,provider_created_at,received_at)
    VALUES ('acct_fixture','test',?,?,?,?,?)`).run('evt_' + (++events), type, objectId, Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000));
  return { sqlite, env, call, login, deliver };
}

const plan = { plan_id: 'render-pro', app_id: 'render', plan_code: 'pro', name: 'Render Pro', description: 'Fixture plan', grace_days: 3,
  entitlement: { ai_tier: 'pro', features: ['Priority queue'] }, reason: 'Create plan', expected_version: 0 };
const price = (interval, amount, expected) => ({ interval, currency: 'hkd', unit_amount: amount, tax_behavior: 'unspecified', enabled: true, reason: 'Set price', expected_version: expected });

test('subscription offerings are configured per App, synced to Stripe, and only sold once complete', async () => {
  const stripe = fakeStripe();
  const f = fixture();
  try {
    const admin = await f.login('admin');
    assert.equal((await admin('/v1/admin/subscription-plans', { ...plan, plan_id: 'notes-pro', app_id: 'notes' })).status, 409, 'lifetime App cannot sell subscriptions');
    assert.equal((await admin('/v1/admin/subscription-plans', plan)).status, 201);
    assert.equal((await admin('/v1/admin/subscription-plans', plan)).status, 409, 'version check');
    let state = await admin('/v1/admin/subscription-plans/render-pro/state', { state: 'active', reason: 'Go live' });
    assert.equal(state.status, 409);
    assert.deepEqual((await state.json()).missing, ['no_enabled_price']);
    assert.equal(stripe.products.size, 0, 'nothing reaches Stripe before the offering is complete');
    assert.equal((await admin('/v1/admin/subscription-plans/render-pro/prices', price('week', 100, 0))).status, 400);
    assert.equal((await admin('/v1/admin/subscription-plans/render-pro/prices', price('month', 4000, 0))).status, 201);
    state = await admin('/v1/admin/subscription-plans/render-pro/state', { state: 'active', reason: 'Go live' });
    assert.equal(state.status, 200);
    assert.equal(stripe.products.size, 1);
    assert.equal([...stripe.prices.values()][0].recurring.interval, 'month');
    // An annual price added to a live offering syncs immediately; a monthly change creates a new version.
    await admin('/v1/admin/subscription-plans/render-pro/prices', price('year', 40000, 0));
    await admin('/v1/admin/subscription-plans/render-pro/prices', price('month', 4500, 1));
    const rows = f.sqlite.prepare("SELECT price_code, version, unit_amount, active, billing_interval FROM prices ORDER BY price_code, version").all().map(r => ({ ...r }));
    assert.deepEqual(rows, [
      { price_code: 'sub-render-pro-month', version: 1, unit_amount: 4000, active: 0, billing_interval: 'month' },
      { price_code: 'sub-render-pro-month', version: 2, unit_amount: 4500, active: 1, billing_interval: 'month' },
      { price_code: 'sub-render-pro-year', version: 1, unit_amount: 40000, active: 1, billing_interval: 'year' },
    ]);
    assert.equal([...stripe.prices.values()].find(p => p.unit_amount === 4000).active, false, 'superseded Stripe price archived');
    const catalog = await (await f.call('/v1/catalog')).json();
    assert.deepEqual(catalog.items.map(item => [item.price_code, item.billing_interval, item.unit_amount]).sort(),
      [['sub-render-pro-month', 'month', 4500], ['sub-render-pro-year', 'year', 40000]]);
    const listed = await (await admin('/v1/admin/subscription-plans')).json();
    assert.equal(listed.items[0].readiness.ready, true);
    assert.equal(listed.items[0].sync_state, 'synced');
    // Price changes are owner decisions; a catalog writer cannot change them.
    f.sqlite.exec("INSERT INTO billing_admin_roles (user_uuid,scope) VALUES ('editor','catalog:write')");
    const editor = await f.login('editor');
    assert.equal((await editor('/v1/admin/subscription-plans/render-pro/prices', price('month', 1, 2))).status, 403);
    // Disable hides the offering; retire stops it for good.
    await admin('/v1/admin/subscription-plans/render-pro/state', { state: 'disabled', reason: 'Pause' });
    assert.equal((await (await f.call('/v1/catalog')).json()).items.length, 0);
    await admin('/v1/admin/subscription-plans/render-pro/state', { state: 'active', reason: 'Resume' });
    assert.equal((await (await f.call('/v1/catalog')).json()).items.length, 2);
  } finally { stripe.restore(); f.sqlite.close(); }
});

test('a paid subscription grants access per invoice line, renews idempotently, and ends when cancelled', async () => {
  const stripe = fakeStripe();
  const f = fixture();
  try {
    const admin = await f.login('admin');
    await admin('/v1/admin/subscription-plans', plan);
    await admin('/v1/admin/subscription-plans/render-pro/prices', price('month', 4000, 0));
    await admin('/v1/admin/subscription-plans/render-pro/state', { state: 'active', reason: 'Go live' });
    const user = await f.login('user-1');
    const buy = op => user('/v1/checkout/session', { price_code: 'sub-render-pro-month', operation_id: op, quantity: 1 }, { 'idempotency-key': op });
    const started = await buy('subscribe-operation-0001');
    assert.equal(started.status, 200);
    const { url } = await started.json();
    assert.match(url, /^https:\/\/checkout\.stripe\.com\/c\/pay\/cs_1$/);
    const session = stripe.sessions.get('cs_1');
    assert.equal(session.mode, 'subscription');
    assert.equal(session.subscription_metadata.aryuki_plan_id, 'render-pro');
    const order = f.sqlite.prepare('SELECT order_kind, plan_id, payment_status FROM orders').get();
    assert.deepEqual({ ...order }, { order_kind: 'subscription', plan_id: 'render-pro', payment_status: 'unpaid' });

    const start = Math.floor(Date.now() / 1000);
    const subId = stripe.complete('cs_1', start);
    f.deliver('checkout.session.completed', 'cs_1');
    await drainStripeInbox(f.env);
    const sub = f.sqlite.prepare('SELECT status, user_uuid, app_id, plan_id FROM subscriptions').get();
    assert.deepEqual({ ...sub }, { status: 'active', user_uuid: 'user-1', app_id: 'render', plan_id: 'render-pro' });
    let grants = f.sqlite.prepare("SELECT valid_until, permanent FROM app_entitlements WHERE source='stripe_subscription'").all();
    assert.equal(grants.length, 1);
    assert.equal(grants[0].valid_until, start + 30 * DAY + 3 * DAY, 'period end plus grace');
    assert.equal(f.sqlite.prepare('SELECT fulfillment_status FROM orders').get().fulfillment_status, 'fulfilled');
    // The same invoice delivered again grants nothing new.
    f.deliver('invoice.paid', 'in_' + subId);
    await drainStripeInbox(f.env);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM app_entitlements WHERE source='stripe_subscription'").get().n, 1);
    // A second subscription to the same App is refused while one is live.
    assert.equal((await buy('subscribe-operation-0002')).status, 409);
    // Renewal: a new paid invoice line extends access.
    stripe.invoice('in_renewal', subId, session.line_items.data[0].price.id, start + 30 * DAY, 4000);
    f.deliver('invoice.paid', 'in_renewal');
    await drainStripeInbox(f.env);
    grants = f.sqlite.prepare("SELECT MAX(valid_until) AS until, COUNT(*) AS n FROM app_entitlements WHERE source='stripe_subscription'").get();
    assert.deepEqual({ ...grants }, { until: start + 63 * DAY, n: 2 });
    const mine = await (await user('/v1/me/subscriptions')).json();
    assert.equal(mine.items.length, 1);
    assert.equal(mine.items[0].interval, 'month');
    assert.equal(mine.items[0].access_until, start + 63 * DAY);
    // billing-sdk reads the same list with a Billing bearer token against the real handler.
    const { BillingClient } = await import('@aryuki-dev/billing-sdk');
    const { ServiceBindingTransport } = await import('@aryuki-dev/shared-types');
    const sdk = new BillingClient(new ServiceBindingTransport({ fetch: request => worker.fetch(request, f.env) }, billing));
    f.env.subject = 'user-1';
    const { access_token } = await (await f.env.AUTH_SERVICE.fetch(new Request(accounts + '/v2/auth/token', { method: 'POST' }))).json();
    const viaSdk = await sdk.subscriptions({ accessToken: access_token });
    assert.deepEqual(viaSdk.items.map(item => [item.plan_id, item.interval, item.active, item.access_until]), [['render-pro', 'month', true, start + 63 * DAY]]);
    // Commercial impact preview (B03) is read-only and reflects the live subscription and its grants.
    const before = f.sqlite.prepare('SELECT (SELECT COUNT(*) FROM app_entitlements) + (SELECT COUNT(*) FROM orders) + (SELECT COUNT(*) FROM subscriptions) AS n').get().n;
    const impact = await (await admin('/v1/admin/catalog/impact/render')).json();
    assert.equal(impact.app.access_model, 'subscription');
    assert.deepEqual(impact.subscriptions, { live: 1, ending_at_period_end: 0 });
    assert.equal(impact.entitlements.users, 1);
    assert.equal(impact.entitlements.by_source.stripe_subscription, 2);
    assert.equal(impact.orders.paid, 1);
    assert.deepEqual(impact.plans.map(item => [item.plan_id, item.state]), [['render-pro', 'active']]);
    assert.equal(impact.products.length, 1);
    assert.equal(f.sqlite.prepare('SELECT (SELECT COUNT(*) FROM app_entitlements) + (SELECT COUNT(*) FROM orders) + (SELECT COUNT(*) FROM subscriptions) AS n').get().n, before);
    assert.equal((await admin('/v1/admin/catalog/impact/missing-app')).status, 404);
    assert.equal((await user('/v1/admin/catalog/impact/render')).status, 403);
    // An invoice for an unknown subscription price is never granted.
    stripe.invoice('in_foreign', subId, 'price_unknown', start + 60 * DAY, 4000);
    f.deliver('invoice.paid', 'in_foreign');
    await drainStripeInbox(f.env);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM app_entitlements WHERE source='stripe_subscription'").get().n, 2);
    // Immediate cancellation caps access at the end time.
    Object.assign(stripe.subscriptions.get(subId), { status: 'canceled', ended_at: start + 40 * DAY });
    f.deliver('customer.subscription.deleted', subId);
    await drainStripeInbox(f.env);
    assert.equal(f.sqlite.prepare("SELECT MAX(valid_until) AS until FROM app_entitlements WHERE source='stripe_subscription'").get().until, start + 40 * DAY);
    assert.equal(f.sqlite.prepare('SELECT status FROM subscriptions').get().status, 'canceled');
    // Retiring the plan keeps subscription history and archives the Stripe objects.
    await admin('/v1/admin/subscription-plans/render-pro/state', { state: 'retired', reason: 'End of offer' });
    assert.equal([...stripe.products.values()][0].active, false);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM subscriptions').get().n, 1);
    assert.equal((await admin('/v1/admin/subscription-plans/render-pro/state', { state: 'active', reason: 'Again' })).status, 409);
  } finally { stripe.restore(); f.sqlite.close(); }
});

test('the webhook filter accepts only Billing subscription objects and subscription invoices', () => {
  assert.equal(subscriptionEventObject({ type: 'customer.subscription.updated', data: { object: { object: 'subscription', id: 'sub_1', metadata: { aryuki_service: 'billing' } } } }), true);
  assert.equal(subscriptionEventObject({ type: 'customer.subscription.updated', data: { object: { object: 'subscription', id: 'sub_1', metadata: {} } } }), false);
  assert.equal(subscriptionEventObject({ type: 'invoice.paid', data: { object: { object: 'invoice', id: 'in_1', parent: { subscription_details: { subscription: 'sub_1' } } } } }), true);
  assert.equal(subscriptionEventObject({ type: 'invoice.paid', data: { object: { object: 'invoice', id: 'in_1' } } }), false);
});

test('price writes need a recent sign-in (step-up); plan text and reads do not', async () => {
  const stripe = fakeStripe();
  const f = fixture();
  try {
    const admin = await f.login('admin');
    assert.ok((await admin('/v1/admin/subscription-plans', plan)).ok);
    f.env.authAge = 600;
    const stale = await admin('/v1/admin/subscription-plans/render-pro/prices', price('month', 4000, 0));
    assert.equal(stale.status, 403);
    assert.equal((await stale.json()).code, 'recent_login_required');
    const lifetime = await admin('/v1/admin/catalog/default-price', { currency: 'hkd', unit_amount: 25000, tax_behavior: 'unspecified', reason: 'Stale attempt', expected_version: 1 });
    assert.equal((await lifetime.json()).code, 'recent_login_required');
    const override = await admin('/v1/admin/catalog/lifetime-overrides', { app_id: 'notes', unit_amount: 18000, tax_behavior: 'unspecified', reason: 'Stale attempt', expected_version: 0 });
    assert.equal((await override.json()).code, 'recent_login_required');
    assert.equal((await admin('/v1/admin/subscription-plans')).status, 200, 'reads stay available');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM subscription_plan_prices').get().n, 0);
    f.env.authAge = 0;
    assert.ok((await admin('/v1/admin/subscription-plans/render-pro/prices', price('month', 4000, 0))).ok);
  } finally { stripe.restore(); f.sqlite.close(); }
});

test('platform plans: one AI tier and one storage plan per person; AI allowances only on AI tiers; storage capacity follows paid periods', async () => {
  const stripe = fakeStripe();
  const f = fixture();
  try {
    const admin = await f.login('admin');
    const platform = (id, group, entitlement) => admin('/v1/admin/subscription-plans', { plan_id: id, app_id: 'billing', plan_code: id, name: id.toUpperCase(),
      description: 'Platform plan', grace_days: 2, plan_group: group, entitlement, reason: 'Create platform plan', expected_version: 0 });
    // AI allowances belong to AI tiers; storage to storage plans; App plans can't add an AI allowance any more.
    assert.equal((await admin('/v1/admin/subscription-plans', { ...plan, plan_id: 'render-ai', entitlement: { ai_allowance: { session_units: 1_000_000, weekly_units: 5_000_000 } } })).status, 409);
    assert.equal((await platform('bad-storage', 'storage', { ai_allowance: { session_units: 1, weekly_units: 2 } })).status, 400);
    assert.equal((await admin('/v1/admin/subscription-plans', { ...plan, plan_id: 'odd', app_id: 'render', plan_group: 'ai' })).status, 400, 'platform plans belong to Billing');
    assert.equal((await platform('pro', 'ai', { ai_allowance: { session_units: 5_000_000, weekly_units: 50_000_000 } })).status, 201);
    assert.equal((await platform('max', 'ai', { ai_allowance: { session_units: 25_000_000, weekly_units: 250_000_000 } })).status, 201);
    assert.equal((await platform('storage-100', 'storage', { storage_bytes: 100 * 1024 ** 3 })).status, 201);
    assert.equal((await platform('empty-ai', 'ai', {})).status, 201);
    await admin('/v1/admin/subscription-plans/empty-ai/prices', price('month', 1000, 0));
    const incomplete = await admin('/v1/admin/subscription-plans/empty-ai/state', { state: 'active', reason: 'Go live' });
    assert.equal(incomplete.status, 409);
    assert.ok((await incomplete.json()).missing.includes('ai_allowance_required'));
    for (const [id, amount] of [['pro', 15000], ['max', 70000], ['storage-100', 2000]]) {
      await admin(`/v1/admin/subscription-plans/${id}/prices`, price('month', amount, 0));
      assert.equal((await admin(`/v1/admin/subscription-plans/${id}/state`, { state: 'active', reason: 'Go live' })).status, 200, id);
    }
    const listed = await (await f.call('/v1/catalog')).json();
    assert.deepEqual(listed.items.map(item => [item.price_code, item.plan_group]).sort(),
      [['sub-max-month', 'ai'], ['sub-pro-month', 'ai'], ['sub-storage-100-month', 'storage']]);
    const user = await f.login('user-1');
    const buy = (code, op) => user('/v1/checkout/session', { price_code: code, operation_id: op, quantity: 1 }, { 'idempotency-key': op });
    const start = Math.floor(Date.now() / 1000);
    // Pro: the AI allowance is applied.
    assert.equal((await buy('sub-pro-month', 'platform-operation-01')).status, 200);
    const proSub = stripe.complete('cs_1', start);
    f.deliver('checkout.session.completed', 'cs_1');
    await drainStripeInbox(f.env);
    const assignment = f.sqlite.prepare("SELECT session_units, weekly_units, state FROM ai_allowance_assignments WHERE user_uuid='user-1'").get();
    // The target is Pro's US$5 / US$50; this fixture has no quota object to push to (ai-allowance tests cover the push).
    assert.deepEqual([assignment.session_units, assignment.weekly_units], [5_000_000, 50_000_000]);
    // One AI tier at a time: Max is refused while Pro is live; a storage plan can be added next to it.
    assert.equal((await buy('sub-max-month', 'platform-operation-02')).status, 409);
    assert.equal((await buy('sub-storage-100-month', 'platform-operation-03')).status, 200);
    const storageSub = stripe.complete('cs_2', start);
    f.deliver('checkout.session.completed', 'cs_2');
    await drainStripeInbox(f.env);
    let grant = f.sqlite.prepare('SELECT bytes, expires_at FROM storage_capacity_grants WHERE grant_id=?').get('subscription:' + storageSub);
    assert.deepEqual({ ...grant }, { bytes: 100 * 1024 ** 3, expires_at: start + 30 * DAY + 2 * DAY });
    // Renewal extends the same grant (no second copy).
    stripe.invoice('in_storage_renewal', storageSub, stripe.sessions.get('cs_2').line_items.data[0].price.id, start + 30 * DAY, 2000);
    f.deliver('invoice.paid', 'in_storage_renewal');
    await drainStripeInbox(f.env);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM storage_capacity_grants WHERE grant_id LIKE 'subscription:%'").get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT expires_at FROM storage_capacity_grants WHERE grant_id=?').get('subscription:' + storageSub).expires_at, start + 62 * DAY);
    // Platform plans are listed under Subscriptions with their group, not as Apps.
    const mine = await (await user('/v1/me/subscriptions')).json();
    assert.deepEqual(mine.items.map(item => [item.plan_id, item.plan_group]).sort(), [['pro', 'ai'], ['storage-100', 'storage']]);
    const apps = await (await user('/v1/me/entitlements')).json();
    assert.ok(!apps.items.some(item => item.app_id === 'billing' && item.source === 'stripe_subscription'));
    // Ending the storage subscription caps its capacity at the end time.
    Object.assign(stripe.subscriptions.get(storageSub), { status: 'canceled', ended_at: start + 40 * DAY });
    f.deliver('customer.subscription.deleted', storageSub);
    await drainStripeInbox(f.env);
    grant = f.sqlite.prepare('SELECT expires_at FROM storage_capacity_grants WHERE grant_id=?').get('subscription:' + storageSub);
    assert.equal(grant.expires_at, start + 40 * DAY);
    assert.ok(proSub);
  } finally { stripe.restore(); f.sqlite.close(); }
});

test('changing platform plans: an upgrade applies now with a pro-rated charge; a downgrade waits for the end of the paid period', async () => {
  const { applyScheduledPlanChanges } = await import('../src/plan-changes.mjs');
  const stripe = fakeStripe();
  const f = fixture();
  try {
    const admin = await f.login('admin');
    for (const [id, session, weekly, amount] of [['pro', 5_000_000, 50_000_000, 15000], ['max', 25_000_000, 250_000_000, 70000]]) {
      await admin('/v1/admin/subscription-plans', { plan_id: id, app_id: 'billing', plan_code: id, name: id.toUpperCase(), description: 'AI plan', grace_days: 0,
        plan_group: 'ai', entitlement: { ai_allowance: { session_units: session, weekly_units: weekly } }, reason: 'Create AI plan', expected_version: 0 });
      await admin(`/v1/admin/subscription-plans/${id}/prices`, price('month', amount, 0));
      assert.equal((await admin(`/v1/admin/subscription-plans/${id}/state`, { state: 'active', reason: 'Go live' })).status, 200);
    }
    const user = await f.login('user-1');
    const start = Math.floor(Date.now() / 1000);
    await user('/v1/checkout/session', { price_code: 'sub-pro-month', operation_id: 'change-operation-01', quantity: 1 }, { 'idempotency-key': 'change-operation-01' });
    const subId = stripe.complete('cs_1', start);
    f.deliver('checkout.session.completed', 'cs_1');
    await drainStripeInbox(f.env);
    const target = () => f.sqlite.prepare("SELECT session_units, source_plan_id FROM ai_allowance_assignments WHERE user_uuid='user-1'").get();
    const mine = async () => (await (await user('/v1/me/subscriptions')).json()).items[0];
    let view = await mine();
    assert.deepEqual(view.change_options.map(o => [o.plan_id, o.direction]), [['max', 'upgrade']]);
    const change = (plan_id, extra = {}) => user(`/v1/me/subscriptions/${subId}/change`, { plan_id, confirm: true, ...extra });
    assert.equal((await user(`/v1/me/subscriptions/${subId}/change`, { plan_id: 'max' })).status, 400, 'needs confirmation');
    // Upgrade: Stripe invoices the difference now (paid), the plan and allowance switch at once.
    const upgraded = await change('max');
    assert.deepEqual(await upgraded.json(), { state: 'applied', plan_id: 'max' });
    assert.deepEqual(stripe.changes.at(-1), { subscription: subId, price: [...stripe.prices.values()].find(p => p.unit_amount === 70000).id, proration: 'always_invoice', payment: 'pending_if_incomplete' });
    assert.equal(f.sqlite.prepare('SELECT plan_id FROM subscriptions').get().plan_id, 'max');
    assert.deepEqual({ ...target() }, { session_units: 25_000_000, source_plan_id: 'max' });
    f.deliver('invoice.paid', 'in_change_1');
    await drainStripeInbox(f.env);
    assert.equal(f.sqlite.prepare('SELECT plan_id FROM subscriptions').get().plan_id, 'max', 'the proration invoice confirms Max (its credit line grants nothing)');
    // Downgrade: scheduled for the period end; Max stays until then; choosing Max again cancels it.
    view = await mine();
    assert.deepEqual(view.change_options.map(o => [o.plan_id, o.direction]), [['pro', 'downgrade']]);
    const scheduled = await (await change('pro')).json();
    assert.equal(scheduled.state, 'scheduled');
    assert.equal(scheduled.effective_at, start + 30 * DAY);
    assert.equal(f.sqlite.prepare('SELECT plan_id FROM subscriptions').get().plan_id, 'max');
    assert.equal(target().source_plan_id, 'max');
    assert.equal((await mine()).pending_plan_name, 'PRO');
    assert.deepEqual(await (await change('max')).json(), { state: 'cancelled' });
    assert.equal((await mine()).pending_plan_id, null);
    await change('pro');
    // Shortly before renewal Billing moves the Stripe price without proration; the renewal invoice switches the plan.
    await applyScheduledPlanChanges(f.env);
    assert.equal(stripe.changes.length, 1, 'not yet: the period has weeks left');
    f.sqlite.prepare('UPDATE subscriptions SET current_period_end=?').run(Math.floor(Date.now() / 1000) + 600);
    await applyScheduledPlanChanges(f.env);
    const proPrice = [...stripe.prices.values()].find(p => p.unit_amount === 15000).id;
    assert.deepEqual(stripe.changes.at(-1), { subscription: subId, price: proPrice, proration: 'none', payment: undefined });
    stripe.invoice('in_renewal', subId, proPrice, start + 30 * DAY, 15000);
    f.deliver('invoice.paid', 'in_renewal');
    await drainStripeInbox(f.env);
    const after = f.sqlite.prepare('SELECT plan_id, pending_plan_id FROM subscriptions').get();
    assert.deepEqual({ ...after }, { plan_id: 'pro', pending_plan_id: null });
    assert.equal(target().source_plan_id, 'pro');
    assert.deepEqual(f.sqlite.prepare("SELECT direction, state FROM subscription_plan_changes ORDER BY created_at, rowid").all().map(r => [r.direction, r.state]),
      [['upgrade', 'applied'], ['downgrade', 'cancelled'], ['cancel_downgrade', 'applied'], ['downgrade', 'applied']]);
  } finally { stripe.restore(); f.sqlite.close(); }
});
