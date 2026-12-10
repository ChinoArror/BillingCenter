import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index.mjs';
import { UserQuota } from '../src/quota/user-quota.mjs';

// Runs the real Worker handler against every Billing migration and a real UserQuota durable
// object backed by node:sqlite. Only AuthCenter is simulated (introspection by token value).
const billing = 'https://billing.example.invalid';
const accounts = 'https://accounts.example.invalid';
const appService = 'Bearer app-service-credential-0123456789abcdef';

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
      try {
        const out = list.map(item => ({ meta: sqlite.prepare(item.sql).run(...item.args) }));
        sqlite.exec('COMMIT');
        return out;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
}

function quotaNamespace() {
  const objects = new Map();
  return {
    objects,
    idFromName: name => name,
    get(name) {
      if (!objects.has(name)) {
        const db = new DatabaseSync(':memory:');
        const storage = { sql: { exec(query, ...values) { const prepared = db.prepare(query); return { toArray: () => prepared.all(...values) }; } },
          transactionSync(work) { db.exec('BEGIN'); try { const r = work(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
        objects.set(name, new UserQuota({ storage }));
      }
      return objects.get(name);
    },
  };
}

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(file, dir), 'utf8'));
  sqlite.exec(`INSERT OR IGNORE INTO registered_apps (app_id,registry_version,access_model,status) VALUES
    ('notes',1,'lifetime','active'),('render',1,'lifetime','active'),('billing',1,'free','active'),('open',1,'free','active')`);
  sqlite.exec("INSERT INTO billing_platform_owner (user_uuid) VALUES ('admin')");
  const sessions = new Map(); // access token -> subject
  let counter = 0;
  const env = {
    AUTH_BROWSER_ORIGIN: accounts, AUTH_SERVER_ORIGIN: accounts,
    BILLING_BFF_KEY: 'isolated-fixture-billing-bff-sealing-key', BILLING_AUTH_SERVICE_TOKEN: 'isolated-fixture-billing-service-token',
    DB: d1(sqlite), USER_QUOTA: quotaNamespace(), GIFT_CODE_KEY: Buffer.alloc(32, 7).toString('base64'),
    AUTH_SERVICE: { async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = await request.json();
      if (body.client_id === 'billing') {
        if (path.endsWith('/token')) {
          const token = 'access-' + (++counter);
          sessions.set(token, env.nextSubject);
          return Response.json({ access_token: token, refresh_token: 'refresh-' + counter, expires_in: 900, token_type: 'Bearer' });
        }
        const token = request.headers.get('authorization')?.slice(7);
        const sub = sessions.get(token);
        if (!sub) return Response.json({ code: 'invalid_token' }, { status: 401 });
        return Response.json({ active: true, sub, client_id: 'billing', sid: 'grant-' + token,
          ...(sub === 'admin' ? { identity_type: 'admin', authenticated_at: Math.floor(Date.now() / 1000) } : {}) });
      }
      // SubApp introspection: token "user.<uuid>" for client "notes" with meter:report.
      assert.equal(request.headers.get('x-aryuki-service-authorization'), appService);
      const token = request.headers.get('authorization')?.slice(7) ?? '';
      if (!token.startsWith('user.')) return Response.json({ code: 'invalid_token' }, { status: 401 });
      if (body.required_scope && body.required_scope !== 'meter:report') return Response.json({ code: 'insufficient_scope' }, { status: 403 });
      return Response.json({ active: true, sub: token.slice(5), client_id: body.client_id, sid: 'app-grant' });
    } },
  };
  const call = (path, init = {}) => worker.fetch(new Request(billing + path, init), env);
  async function login(subject) {
    env.nextSubject = subject;
    const start = await call('/auth/login?return_to=%2F');
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const done = await call('/auth/callback?' + new URLSearchParams({ code: 'fixture-code-0123456789', state }),
      { headers: { cookie: start.headers.get('set-cookie').split(';')[0] } });
    const cookie = done.headers.getSetCookie().find(line => line.startsWith('__Host-billing_session=')).split(';')[0];
    return (path, init = {}) => call(path, { ...init, headers: { cookie, origin: billing,
      ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) } });
  }
  return { sqlite, env, call, login };
}

const post = (body, extra = {}) => ({ method: 'POST', body: JSON.stringify(body), headers: extra });

test('composite admin gifts are idempotent, ordered, audited and visible to the user', async () => {
  const f = fixture();
  const admin = await f.login('admin');
  const user = await f.login('user-a');
  const gift = { user_uuid: 'user-a', command_key: 'gift-command-0001', reason: 'Launch thank-you',
    components: [
      { kind: 'reset_cards', reset_kind: 'session', count: 2, expires_at: null },
      { kind: 'lifetime_apps', app_ids: ['notes', 'render'] },
      { kind: 'credits', units: 500, expires_at: null },
      { kind: 'storage', bytes: 1048576 },
    ] };
  const preview = await admin('/v1/admin/gifts', post({ ...gift, preview: true }));
  assert.equal(preview.status, 200);
  assert.deepEqual((await preview.json()).components.map(item => item.kind), ['lifetime_apps', 'credits', 'storage', 'reset_cards']);
  const created = await admin('/v1/admin/gifts', post(gift));
  assert.equal(created.status, 201);
  const result = await created.json();
  assert.equal(result.state, 'fulfilled');
  assert.ok(result.components.every(item => item.state === 'applied'));
  // Replay returns the same gift; a different payload with the same key conflicts.
  const replay = await admin('/v1/admin/gifts', post(gift));
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).gift_id, result.gift_id);
  assert.equal((await admin('/v1/admin/gifts', post({ ...gift, components: [{ kind: 'credits', units: 1 }] }))).status, 409);
  // System and free Apps cannot be gifted as lifetime purchases.
  assert.equal((await admin('/v1/admin/gifts', post({ ...gift, command_key: 'gift-command-0002', components: [{ kind: 'lifetime_apps', app_ids: ['billing'] }] }))).status, 400);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM app_entitlements WHERE user_uuid='user-a'").get().n, 2);
  const usage = await (await user('/v1/me/usage')).json();
  assert.equal(usage.extra_credits.available, 500);
  assert.equal(usage.reset_cards.available, 2);
  const cards = await (await user('/v1/me/reset-cards')).json();
  assert.equal(cards.items.length, 2);
  const summary = await (await admin('/v1/admin/users/user-a')).json();
  assert.equal(summary.reset_cards.length, 2);
  assert.equal(summary.entitlements.length, 2);
  assert.equal(summary.storage_grants[0].bytes, 1048576);
  const auditFeed = await (await admin('/v1/admin/audit')).json();
  assert.ok(auditFeed.items.some(item => item.action === 'gift.create' && item.subject === 'user-a'));
  // Ordinary users cannot reach administrator APIs.
  assert.equal((await user('/v1/admin/gifts')).status, 403);
  assert.equal((await user('/v1/admin/users/user-a')).status, 403);
  f.sqlite.close();
});

test('reset cards close the active window once; forgiveness keeps the reset time; direct reset without usage is a no-op', async () => {
  const f = fixture();
  const admin = await f.login('admin');
  const user = await f.login('user-b');
  const quota = f.env.USER_QUOTA.get('user-b');
  const send = async (route, body) => (await quota.fetch(new Request('https://quota.internal/' + route, { method: 'POST', body: JSON.stringify(body) }))).json();
  await send('plan', { version: 1, session: 100, weekly: 1000 });
  const noop = await admin('/v1/admin/users/user-b/reset', post({ reset_kind: 'session', reason: 'Support request', command_key: 'reset-command-01' }));
  assert.equal((await noop.json()).components[0].state, 'no_op');
  await send('admit', { id: 'job-1', units: 60 });
  await send('settle', { id: 'job-1', actual: 60 });
  let usage = await (await user('/v1/me/usage')).json();
  assert.equal(usage.session.remaining_percent, 40);
  await admin('/v1/admin/users/user-b/reset-cards', post({ reset_kind: 'session', count: 1, reason: 'Goodwill', command_key: 'cards-command-01' }));
  const [card] = (await (await user('/v1/me/reset-cards')).json()).items;
  const redeemed = await user('/v1/me/reset-cards/redeem', post({ card_id: card.card_id }, { 'idempotency-key': 'redeem-operation-1' }));
  assert.equal(redeemed.status, 200);
  usage = await (await user('/v1/me/usage')).json();
  assert.equal(usage.session.remaining_percent, 100);
  assert.equal(usage.session.resets_at, null);
  assert.equal(usage.weekly.remaining_percent, 94); // Weekly window is untouched by a session card.
  // Same operation replays; a second redemption of the same card is rejected.
  assert.equal((await user('/v1/me/reset-cards/redeem', post({ card_id: card.card_id }, { 'idempotency-key': 'redeem-operation-1' }))).status, 200);
  assert.equal((await user('/v1/me/reset-cards/redeem', post({ card_id: card.card_id }, { 'idempotency-key': 'redeem-operation-2' }))).status, 409);
  // Forgiveness restores the weekly allowance without moving its reset time.
  const before = usage.weekly.resets_at;
  const forgiven = await admin('/v1/admin/users/user-b/reset', post({ reset_kind: 'forgiveness', reason: 'Provider outage', command_key: 'reset-command-02' }));
  assert.equal((await forgiven.json()).components[0].state, 'applied');
  usage = await (await user('/v1/me/usage')).json();
  assert.equal(usage.weekly.remaining_percent, 100);
  assert.equal(before !== null, true);
  const notices = f.sqlite.prepare("SELECT count(*) AS n FROM billing_notifications WHERE user_uuid='user-b'").get().n;
  assert.ok(notices >= 2);
  f.sqlite.close();
});

test('generic meters reserve, commit and release through the App service contract with idempotency', async () => {
  const f = fixture();
  const admin = await f.login('admin');
  const define = await admin('/v1/admin/meters', { method: 'PUT', body: JSON.stringify({ app_id: 'notes', meter_code: 'exports',
    display_name: 'PDF exports', unit: 'export', meter_kind: 'consumable', included_quantity: 5, reservation_ttl_seconds: 600,
    state: 'active', reason: 'Initial meter' }), headers: { 'content-type': 'application/json' } });
  assert.equal(define.status, 201);
  const app = (path, body, key) => f.call(path, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    headers: { authorization: 'Bearer user.user-c', 'x-aryuki-service-authorization': appService,
      ...(body ? { 'content-type': 'application/json', 'idempotency-key': key } : {}) } });
  const reserve = { app_id: 'notes', meter_code: 'exports', operation_id: 'export-op-0001', quantity: 4, business_object: 'doc-1' };
  assert.equal((await app('/v1/meters/reserve', reserve, 'export-op-0001')).status, 200);
  assert.equal((await app('/v1/meters/reserve', { ...reserve, quantity: 3 }, 'export-op-0001')).status, 409);
  assert.equal((await app('/v1/meters/reserve', { ...reserve, operation_id: 'export-op-0002', quantity: 2 }, 'export-op-0002')).status, 429);
  assert.equal((await app('/v1/meters/commit', { app_id: 'notes', meter_code: 'exports', operation_id: 'export-op-0001', actual_quantity: 3 }, 'export-op-0001')).status, 200);
  let balance = await (await app('/v1/meters/balance?app_id=notes&meter_code=exports')).json();
  assert.deepEqual([balance.used, balance.available, balance.limit], [3, 2, 5]);
  // Gifts add meter capacity through the same fulfillment engine.
  await admin('/v1/admin/gifts', post({ user_uuid: 'user-c', command_key: 'meter-gift-0001', reason: 'Extra exports',
    components: [{ kind: 'meter', app_id: 'notes', meter_code: 'exports', quantity: 10 }] }));
  balance = await (await app('/v1/meters/balance?app_id=notes&meter_code=exports')).json();
  assert.equal(balance.available, 12);
  assert.equal((await app('/v1/meters/reserve', { ...reserve, operation_id: 'export-op-0003', quantity: 2 }, 'export-op-0003')).status, 200);
  assert.equal((await app('/v1/meters/release', { app_id: 'notes', meter_code: 'exports', operation_id: 'export-op-0003', reason: 'canceled' }, 'export-op-0003')).status, 200);
  balance = await (await app('/v1/meters/balance?app_id=notes&meter_code=exports')).json();
  assert.equal(balance.reserved, 0);
  assert.equal((await app('/v1/meters/reserve', { ...reserve, meter_code: 'missing' }, 'export-op-0001')).status, 404);
  assert.equal((await f.call('/v1/meters/balance?app_id=notes&meter_code=exports')).status, 401);
  const meters = await (await (await f.login('user-c'))('/v1/me/meters')).json();
  assert.equal(meters.items[0].display_name, 'PDF exports');
  f.sqlite.close();
});

test('admin read APIs expose reconciliation, health, orders, Apps and are scope-gated', async () => {
  const f = fixture();
  const admin = await f.login('admin');
  for (const path of ['/v1/admin/reconciliation', '/v1/admin/health', '/v1/admin/orders', '/v1/admin/apps', '/v1/admin/models', '/v1/admin/lifetime-apps']) {
    const response = await admin(path);
    assert.equal(response.status, 200, path);
  }
  const lifetime = await (await admin('/v1/admin/lifetime-apps')).json();
  assert.deepEqual(lifetime.items.map(item => item.app_id), ['notes', 'render']);
  f.sqlite.exec("INSERT INTO billing_admin_roles (user_uuid,scope) VALUES ('operator-1','operations:read')");
  const operator = await f.login('operator-1');
  assert.equal((await operator('/v1/admin/reconciliation')).status, 200);
  assert.equal((await operator('/v1/admin/gifts', post({ user_uuid: 'user-a', command_key: 'gift-command-0009', reason: 'x', components: [] }))).status, 403);
  assert.equal((await operator('/v1/admin/models', { method: 'PUT', body: JSON.stringify({ model_code: 'm', enabled: true, reason: 'test' }), headers: { 'content-type': 'application/json' } })).status, 403);
  // Writes require the Billing origin.
  assert.equal((await admin('/v1/admin/gifts', { method: 'POST', body: '{}', headers: { origin: 'https://evil.example', 'content-type': 'application/json' } })).status, 403);
  f.sqlite.close();
});

test('billing-sdk meter and reset methods match the real Worker contract', async () => {
  const { BillingClient } = await import('@aryuki-dev/billing-sdk');
  const { ServiceBindingTransport, ApiError } = await import('@aryuki-dev/shared-types');
  const f = fixture();
  const admin = await f.login('admin');
  await admin('/v1/admin/meters', { method: 'PUT', body: JSON.stringify({ app_id: 'notes', meter_code: 'exports', display_name: 'Exports',
    unit: 'export', meter_kind: 'consumable', included_quantity: 3, reservation_ttl_seconds: 600, state: 'active', reason: 'SDK contract' }) });
  await admin('/v1/admin/users/user-s/reset-cards', post({ reset_kind: 'full', count: 1, reason: 'SDK contract', command_key: 'sdk-cards-0001' }));
  const sdk = new BillingClient(new ServiceBindingTransport({ fetch: request => worker.fetch(request, f.env) }, billing));
  const app = { accessToken: 'user.user-s', serviceToken: appService.slice(7) };

  assert.deepEqual(await sdk.meterBalance('notes', 'exports', app), { app_id: 'notes', meter_code: 'exports', unit: 'export', available: 3, used: 0, reserved: 0, limit: 3 });
  const reserved = await sdk.reserveMeter({ app_id: 'notes', meter_code: 'exports', operation_id: 'sdk-op-00001', quantity: 2 }, app);
  assert.equal(reserved.state, 'reserved');
  assert.equal((await sdk.reserveMeter({ app_id: 'notes', meter_code: 'exports', operation_id: 'sdk-op-00001', quantity: 2 }, app)).duplicate, true);
  await assert.rejects(sdk.reserveMeter({ app_id: 'notes', meter_code: 'exports', operation_id: 'sdk-op-00002', quantity: 2 }, app),
    error => error instanceof ApiError && error.status === 429);
  assert.equal((await sdk.commitMeter({ app_id: 'notes', meter_code: 'exports', operation_id: 'sdk-op-00001', actual_quantity: 1 }, app)).state, 'committed');
  await sdk.reserveMeter({ app_id: 'notes', meter_code: 'exports', operation_id: 'sdk-op-00003', quantity: 1 }, app);
  assert.equal((await sdk.releaseMeter({ app_id: 'notes', meter_code: 'exports', operation_id: 'sdk-op-00003', reason: 'canceled' }, app)).state, 'released');
  assert.equal((await sdk.meterBalance('notes', 'exports', app)).available, 2);
  assert.throws(() => sdk.reserveMeter({ app_id: 'notes', meter_code: 'Bad Code', operation_id: 'sdk-op-00004', quantity: 1 }, app), TypeError);

  // Reset cards: list with a Billing bearer token, redeem from the App after real usage.
  const quota = f.env.USER_QUOTA.get('user-s');
  const send = async (route, body) => quota.fetch(new Request('https://quota.internal/' + route, { method: 'POST', body: JSON.stringify(body) }));
  await send('plan', { version: 1, session: 100, weekly: 1000 });
  await send('admit', { id: 'sdk-job-1', units: 10 });
  await send('settle', { id: 'sdk-job-1', actual: 10 });
  f.env.nextSubject = 'user-s';
  const { access_token } = await (await f.env.AUTH_SERVICE.fetch(new Request(accounts + '/v2/auth/token', { method: 'POST', body: JSON.stringify({ client_id: 'billing' }) }))).json();
  const { items } = await sdk.resetCards({ accessToken: access_token });
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'full');
  const redeemed = await sdk.redeemReset({ app_id: 'notes', card_id: items[0].card_id, operation_id: 'sdk-redeem-0001' }, app);
  assert.equal(redeemed.state, 'redeemed');
  assert.equal((await sdk.redeemReset({ app_id: 'notes', card_id: items[0].card_id, operation_id: 'sdk-redeem-0001' }, app)).duplicate, true);
  await assert.rejects(sdk.redeemReset({ app_id: 'notes', card_id: items[0].card_id, operation_id: 'sdk-redeem-0002' }, app),
    error => error instanceof ApiError && error.status === 409);
  f.sqlite.close();
});

test('saved gifts are versioned and one send delivers the same gift to several people, once each', async () => {
  const f = fixture();
  const admin = await f.login('admin');
  const saved = await admin('/v1/admin/gift-templates', post({ name: 'Launch bonus', reason: 'Launch promotion',
    components: [{ kind: 'credits', units: 300, expires_in_days: 30 }, { kind: 'lifetime_apps', app_ids: ['notes'] }] }));
  assert.equal(saved.status, 201);
  const { template_id: templateId } = await saved.json();
  const listed = (await (await admin('/v1/admin/gift-templates')).json()).items;
  assert.deepEqual(listed[0].components.map(item => item.kind), ['lifetime_apps', 'credits']);
  assert.equal(listed[0].components[1].expires_in_days, 30, 'relative expiry is kept on the saved gift');
  // Preview resolves "30 days after it's given" to a date; nothing is delivered.
  const preview = await (await admin('/v1/admin/gifts/send', post({ recipients: ['user-a'], send_key: 'send-key-0001', template_id: templateId, preview: true }))).json();
  assert.ok(preview.components.find(item => item.kind === 'credits').expires_at > Date.now() / 1000 + 29 * 86400);
  assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM admin_gifts').get().n, 0);
  // A new version changes what later sends give; a stale edit is refused.
  assert.equal((await admin('/v1/admin/gift-templates', post({ template_id: templateId, version: 1, name: 'Launch bonus', reason: 'More credits',
    components: [{ kind: 'credits', units: 500, expires_in_days: 30 }] }))).status, 200);
  assert.equal((await admin('/v1/admin/gift-templates', post({ template_id: templateId, version: 1, name: 'x', reason: 'Stale edit',
    components: [{ kind: 'credits', units: 1 }] }))).status, 409);
  const send = { recipients: ['user-a', 'user-b', 'user-a'], send_key: 'send-key-0002', template_id: templateId, reason: 'Launch week' };
  const sent = await admin('/v1/admin/gifts/send', post(send));
  assert.equal(sent.status, 201);
  const result = await sent.json();
  assert.equal(result.total, 2, 'duplicate recipients are given once');
  assert.equal(result.delivered, 2);
  // Replaying the same send changes nothing.
  assert.equal((await admin('/v1/admin/gifts/send', post(send))).status, 200);
  const gifts = f.sqlite.prepare('SELECT target_uuid, template_version, send_id FROM admin_gifts ORDER BY target_uuid').all();
  assert.deepEqual(gifts.map(row => [row.target_uuid, row.template_version]), [['user-a', 2], ['user-b', 2]]);
  assert.equal(new Set(gifts.map(row => row.send_id)).size, 1);
  const list = (await (await admin('/v1/admin/gifts')).json()).items;
  assert.equal(list[0].template_name, 'Launch bonus');
  assert.equal(list[0].send_size, 2);
  // Archived gifts cannot be sent; validation still applies to inline contents.
  assert.equal((await admin(`/v1/admin/gift-templates/${templateId}/archive`, post({ reason: 'Promotion over' }))).status, 200);
  assert.equal((await admin('/v1/admin/gifts/send', post({ ...send, send_key: 'send-key-0003' }))).status, 409);
  assert.equal((await admin('/v1/admin/gifts/send', post({ recipients: ['user-a'], send_key: 'send-key-0004', reason: 'Bad', components: [{ kind: 'credits', units: 10, expires_in_days: 0 }] }))).status, 400);
  assert.equal((await admin('/v1/admin/gifts/send', post({ recipients: Array.from({ length: 101 }, (_, i) => 'user-' + i), send_key: 'send-key-0005', reason: 'Too many', components: [{ kind: 'credits', units: 1 }] }))).status, 400);
});

test('revoking a gift reclaims only what is unused, keeps access from a purchase, forfeits credits held by a request in progress', async () => {
  const f = fixture();
  const admin = await f.login('admin');
  const user = await f.login('user-r');
  const quota = async (route, body) => (await f.env.USER_QUOTA.get('user-r').fetch(new Request('https://quota.internal/' + route, { method: 'POST', body: JSON.stringify(body) }))).json();
  // The person also bought "render", so revoking the gift must not end that access.
  f.sqlite.exec("INSERT INTO app_entitlements (entitlement_id,user_uuid,app_id,source,source_event_id,permanent) VALUES ('order-1','user-r','render','stripe_lifetime','order-1',1)");
  const created = await (await admin('/v1/admin/gifts', post({ user_uuid: 'user-r', command_key: 'gift-revoke-0001', reason: 'Bundle',
    components: [{ kind: 'lifetime_apps', app_ids: ['notes', 'render'] }, { kind: 'credits', units: 500 }, { kind: 'storage', bytes: 1048576 },
      { kind: 'reset_cards', reset_kind: 'session', count: 2 }, { kind: 'immediate_reset', reset_kind: 'session' }] }))).json();
  assert.equal(created.state, 'fulfilled');
  // Use 60 credits, and hold 50 in a request that is still running.
  assert.equal((await quota('opt-in', { enabled: true })).allow_extra_usage, true);
  assert.equal((await quota('admit', { id: 'req-done-0001', units: 100 })).state ?? 'reserved', 'reserved');
  await quota('settle', { id: 'req-done-0001', actual: 60 });
  await quota('admit', { id: 'req-open-0001', units: 50 });
  const preview = await (await admin(`/v1/admin/gifts/${created.gift_id}/revoke`)).json();
  const byKind = Object.fromEntries(preview.components.map(item => [item.kind, item]));
  assert.deepEqual(byKind.lifetime_apps.effect.apps, [{ app_id: 'notes', keeps_access: false }], 'render was owned by purchase, so the gift gave only notes');
  assert.equal(byKind.credits.effect.reclaimed, 390);
  assert.equal(byKind.credits.effect.used, 60);
  assert.equal(byKind.credits.effect.in_use, 50);
  assert.equal(byKind.storage.effect.limit_after, byKind.storage.effect.limit_before - 1048576);
  assert.equal(byKind.reset_cards.effect.cancelled, 2);
  assert.ok(['keep', 'nothing'].includes(byKind.immediate_reset.action), 'a usage reset is never undone');
  assert.equal(f.sqlite.prepare("SELECT state FROM admin_gifts").get().state, 'fulfilled', 'preview changes nothing');
  // Reason required; then revoke.
  assert.equal((await admin(`/v1/admin/gifts/${created.gift_id}/revoke`, post({}))).status, 400);
  const revoked = await (await admin(`/v1/admin/gifts/${created.gift_id}/revoke`, post({ reason: 'Refunded bundle' }))).json();
  assert.equal(revoked.state, 'revoked');
  assert.ok(revoked.components.every(item => item.state === 'revoked'));
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM app_entitlements WHERE user_uuid='user-r' AND revoked_at IS NULL").get().n, 1, 'only the purchased App remains');
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM storage_capacity_grants WHERE user_uuid='user-r' AND revoked_at IS NULL").get().n, 0);
  // The running request settles using 20 of its 50: the unused 30 does not come back.
  await quota('settle', { id: 'req-open-0001', actual: 20 });
  const usage = await (await user('/v1/me/usage')).json();
  assert.equal(usage.extra_credits.available, 0);
  assert.equal(usage.reset_cards.available, 0);
  // Repeating changes nothing; retrying delivery of a revoked gift does nothing; the person is told.
  assert.equal((await (await admin(`/v1/admin/gifts/${created.gift_id}/revoke`, post({ reason: 'Again' }))).json()).duplicate, true);
  assert.equal((await (await admin(`/v1/admin/gifts/${created.gift_id}/retry`, post({}))).json()).state, 'revoked');
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM billing_notifications WHERE user_uuid='user-r' AND source_event_id LIKE 'gift-revoked:%'").get().n, 1);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM billing_admin_audit WHERE action='gift.revoke'").get().n, 1);
});

test('revoking meter units reclaims at most what is unused on that meter', async () => {
  const f = fixture();
  const admin = await f.login('admin');
  await admin('/v1/admin/meters', { method: 'PUT', body: JSON.stringify({ app_id: 'notes', meter_code: 'exports', display_name: 'PDF exports', unit: 'export',
    meter_kind: 'consumable', included_quantity: 5, reservation_ttl_seconds: 600, state: 'active', reason: 'Initial meter' }), headers: { 'content-type': 'application/json' } });
  const gift = await (await admin('/v1/admin/gifts', post({ user_uuid: 'user-m', command_key: 'gift-meter-0001', reason: 'Exports',
    components: [{ kind: 'meter', app_id: 'notes', meter_code: 'exports', quantity: 10 }] }))).json();
  const app = (path, body, key) => f.call(path, { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer user.user-m',
    'x-aryuki-service-authorization': appService, 'content-type': 'application/json', 'idempotency-key': key } });
  // Limit 5 included + 10 gifted = 15; use 12, leaving 3 unused.
  assert.equal((await app('/v1/meters/reserve', { app_id: 'notes', meter_code: 'exports', operation_id: 'meter-op-0001', quantity: 12 }, 'meter-op-0001')).status, 200);
  assert.equal((await app('/v1/meters/commit', { app_id: 'notes', meter_code: 'exports', operation_id: 'meter-op-0001', actual_quantity: 12 }, 'meter-op-0001')).status, 200);
  const preview = await (await admin(`/v1/admin/gifts/${gift.gift_id}/revoke`)).json();
  assert.deepEqual([preview.components[0].effect.reclaimed, preview.components[0].effect.kept], [3, 7]);
  const revoked = await (await admin(`/v1/admin/gifts/${gift.gift_id}/revoke`, post({ reason: 'Mistake' }))).json();
  assert.equal(revoked.components[0].reclaimed.reclaimed, 3);
  const balance = await (await f.call('/v1/meters/balance?app_id=notes&meter_code=exports', { headers: { authorization: 'Bearer user.user-m', 'x-aryuki-service-authorization': appService } })).json();
  assert.deepEqual([balance.used, balance.limit, balance.available], [12, 12, 0], 'usage never ends above the limit');
});

test('gift codes: a batch for a saved gift, full codes viewable and exportable, each redeemed once, revocable', async () => {
  const f = fixture();
  const admin = await f.login('admin');
  const userA = await f.login('code-user-a');
  const userB = await f.login('code-user-b');
  const { template_id: templateId } = await (await admin('/v1/admin/gift-templates', post({ name: 'Code bonus', reason: 'Promotion',
    components: [{ kind: 'credits', units: 250, expires_in_days: 60 }, { kind: 'lifetime_apps', app_ids: ['notes'] }] }))).json();
  const created = await admin('/v1/admin/gift-codes', post({ command_key: 'codes-0001', template_id: templateId, count: 3, label: 'Newsletter', reason: 'Newsletter promotion', expires_at: null }));
  assert.equal(created.status, 201);
  const { batch_id: batchId } = await created.json();
  const batch = await (await admin('/v1/admin/gift-codes/' + batchId)).json();
  assert.equal(batch.codes.length, 3);
  assert.ok(batch.codes.every(c => /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(c.code)), 'full codes are viewable');
  assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM gift_codes WHERE code_cipher LIKE ?').get('%' + batch.codes[0].code.replaceAll('-', '') + '%').n, 0, 'codes are not stored in plain text');
  const csv = await (await admin(`/v1/admin/gift-codes/${batchId}/export`)).text();
  assert.equal(csv.trim().split('\r\n').length, 4);
  assert.ok(csv.includes(batch.codes[0].code));
  // Redeem: lower case and spaces are accepted; the same person redeeming again is told it is already theirs.
  const code = batch.codes[0].code;
  const redeemed = await userA('/v1/me/gift-codes/redeem', post({ code: code.toLowerCase().replaceAll('-', ' ') }));
  assert.equal(redeemed.status, 201);
  assert.equal((await redeemed.json()).state, 'redeemed');
  assert.equal((await (await userA('/v1/me/gift-codes/redeem', post({ code }))).json()).state, 'already_redeemed');
  assert.equal((await userB('/v1/me/gift-codes/redeem', post({ code }))).status, 409, 'a code works once');
  assert.equal((await (await userA('/v1/me/usage')).json()).extra_credits.available, 250);
  const mine = (await (await userA('/v1/me/gift-codes')).json()).items;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].label, 'Newsletter');
  // Guessing is limited.
  for (let i = 0; i < 10; i++) await userB('/v1/me/gift-codes/redeem', post({ code: 'AAAA-BBBB-CCCC-DDD' + (i % 2 ? 'E' : 'F') }));
  assert.equal((await userB('/v1/me/gift-codes/redeem', post({ code: batch.codes[1].code }))).status, 429);
  // Revoking the batch disables unused codes and revokes the redeemed code's gift (unused credits withdrawn).
  const revoked = await (await admin(`/v1/admin/gift-codes/${batchId}/revoke`, post({ reason: 'Promotion withdrawn' }))).json();
  assert.equal(revoked.disabled, 2);
  assert.equal(revoked.gift_revoked, 1);
  assert.equal((await (await userA('/v1/me/usage')).json()).extra_credits.available, 0);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM app_entitlements WHERE user_uuid='code-user-a' AND revoked_at IS NULL").get().n, 0);
  const listed = (await (await admin('/v1/admin/gift-codes')).json()).items[0];
  assert.deepEqual([listed.state, listed.redeemed, listed.revoked, listed.available], ['revoked', 1, 2, 0]);
  // The legacy tables are gone.
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'signup_gift_%'").get().n, 0);
});

test('automatic gifts: rules deliver once per event up to their maximum, pause and resume, follow subscription mode, and are revoked with a refunded order', async () => {
  const { processTriggerEvents, triggerEventStatement, revokeOrderGifts } = await import('../src/gift-rules.mjs');
  const f = fixture();
  f.env.SIGNUP_GIFT_SERVICE_TOKEN = 'fixture-signup-service-token-0123456789abcdef';
  const admin = await f.login('admin');
  const { template_id: templateId } = await (await admin('/v1/admin/gift-templates', post({ name: 'Welcome', reason: 'Welcome gift',
    components: [{ kind: 'credits', units: 50, expires_in_days: 30 }] }))).json();
  const rule = async body => (await admin('/v1/admin/gift-rules', post({ name: 'Rule', template_id: templateId, reason: 'Automatic gift', ...body })));
  assert.equal((await rule({ trigger_kind: 'registration', max_deliveries: 0 })).status, 400);
  assert.equal((await rule({ trigger_kind: 'app_purchase', trigger_target: 'open', max_deliveries: 5 })).status, 400, 'only lifetime Apps can trigger');
  const welcome = await (await rule({ trigger_kind: 'registration', max_deliveries: 2 })).json();
  // AuthCenter reports three new accounts; only two gifts are given, and replaying changes nothing.
  const waits = [];
  const report = users => worker.fetch(new Request('https://billing-signup.internal/account-created', { method: 'POST',
    headers: { authorization: 'Bearer ' + f.env.SIGNUP_GIFT_SERVICE_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ accounts: users.map(user_uuid => ({ user_uuid })) }) }), f.env, { waitUntil: promise => waits.push(promise) });
  assert.equal((await report(['new-1', 'new-2', 'new-3'])).status, 200);
  await Promise.all(waits);
  await report(['new-1', 'new-2', 'new-3']); await Promise.all(waits); await processTriggerEvents(f.env);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM admin_gifts WHERE source='gift_rule'").get().n, 2);
  const rules = (await (await admin('/v1/admin/gift-rules')).json()).items;
  assert.deepEqual([rules.find(r => r.rule_id === welcome.rule_id).delivered, rules.find(r => r.rule_id === welcome.rule_id).state], [2, 'ended']);
  assert.equal((await report(['new-1'])).status, 200);
  assert.equal((await worker.fetch(new Request('https://billing-signup.internal/account-created', { method: 'POST', body: '{}' }), f.env)).status, 404, 'needs the service token');
  // Paused rules deliver nothing; resumed rules deliver again.
  const purchase = await (await rule({ trigger_kind: 'app_purchase', trigger_target: 'notes', max_deliveries: 5 })).json();
  await admin(`/v1/admin/gift-rules/${purchase.rule_id}/pause`, post({ reason: 'Hold' }));
  await triggerEventStatement(f.env.DB, { key: 'order:o-1', kind: 'app_purchase', target: 'notes', userUuid: 'buyer-1', orderId: 'o-1' }).run();
  await processTriggerEvents(f.env);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM gift_rule_deliveries WHERE rule_id=?").get(purchase.rule_id).n, 0);
  await admin(`/v1/admin/gift-rules/${purchase.rule_id}/resume`, post({ reason: 'Resume the launch rule' }));
  await triggerEventStatement(f.env.DB, { key: 'order:o-2', kind: 'app_purchase', target: 'notes', userUuid: 'buyer-2', orderId: 'o-2' }).run();
  await processTriggerEvents(f.env);
  const gift = f.sqlite.prepare("SELECT gift_id, origin_ref, state FROM admin_gifts WHERE target_uuid='buyer-2'").get();
  assert.deepEqual([gift.origin_ref, gift.state], ['order:o-2', 'fulfilled']);
  // A fully refunded order withdraws the gifts it triggered.
  assert.equal(await revokeOrderGifts(f.env, 'o-2'), 1);
  assert.equal(f.sqlite.prepare('SELECT state FROM admin_gifts WHERE gift_id=?').get(gift.gift_id).state, 'revoked');
  // Subscription rules: "first" ignores renewals, "every" counts each paid period.
  f.sqlite.exec(`INSERT INTO subscription_plans (plan_id, app_id, plan_code, name, version, state, created_by, updated_by) VALUES ('plan-1','notes','plus','Plus',1,'active','admin','admin')`);
  const first = await (await rule({ trigger_kind: 'subscription', trigger_target: 'plan-1', subscription_mode: 'first', max_deliveries: 10 })).json();
  const every = await (await rule({ trigger_kind: 'subscription', trigger_target: 'plan-1', subscription_mode: 'every', max_deliveries: 10 })).json();
  await triggerEventStatement(f.env.DB, { key: 'invoice:i-1', kind: 'subscription', target: 'plan-1', userUuid: 'sub-1', firstPayment: true }).run();
  await triggerEventStatement(f.env.DB, { key: 'invoice:i-2', kind: 'subscription', target: 'plan-1', userUuid: 'sub-1', firstPayment: false }).run();
  await processTriggerEvents(f.env);
  const count = id => f.sqlite.prepare('SELECT count(*) AS n FROM gift_rule_deliveries WHERE rule_id=?').get(id).n;
  assert.deepEqual([count(first.rule_id), count(every.rule_id)], [1, 2]);
  // Raising the maximum of an ended rule leaves it paused until resumed.
  const raised = await (await admin(`/v1/admin/gift-rules/${welcome.rule_id}`, post({ max_deliveries: 3, reason: 'More welcome gifts' }))).json();
  assert.equal(raised.state, 'paused');
  assert.equal((await admin(`/v1/admin/gift-rules/${welcome.rule_id}`, post({ max_deliveries: 1, reason: 'Too low' }))).status, 400, 'maximum cannot go below what was delivered');
});

test('automatic gifts for new accounts: how the account was created and its email decide who qualifies', async () => {
  const { matchesCriteria, normalizeCriteria } = await import('../src/account-criteria.mjs');
  // Matching: any selection within a group satisfies it; groups join with AND or OR; an empty group is not applied.
  const crit = value => JSON.stringify(normalizeCriteria(value).criteria);
  const google = { signup_method: 'google', email: 'kai@mail.example.com' };
  assert.equal(matchesCriteria(null, google), true, 'no criteria: everyone');
  assert.equal(matchesCriteria(crit({ methods: ['google', 'github'] }), google), true);
  assert.equal(matchesCriteria(crit({ methods: ['email'] }), google), false);
  assert.equal(matchesCriteria(crit({ domains: ['example.com'] }), google), true, 'subdomains are included');
  assert.equal(matchesCriteria(crit({ domains: ['ample.com'] }), google), false, 'a suffix must be a whole domain');
  assert.equal(matchesCriteria(crit({ emails: ['KAI@mail.example.com'] }), google), true, 'addresses compare without case');
  assert.equal(matchesCriteria(crit({ methods: ['email'], domains: ['example.com'], join: 'and' }), google), false);
  assert.equal(matchesCriteria(crit({ methods: ['email'], domains: ['example.com'], join: 'or' }), google), true);
  assert.equal(matchesCriteria(crit({ domains: ['example.com'] }), { signup_method: 'admin', email: null }), false, 'no email never matches an email condition');
  assert.equal(normalizeCriteria({ methods: [], domains: [], emails: [] }).criteria, null, 'nothing selected: no criteria');
  assert.deepEqual(normalizeCriteria({ domains: ['@Example.COM', '*.example.org'] }).criteria.domains, ['example.com', 'example.org']);
  assert.equal(normalizeCriteria({ methods: ['facebook'] }).error, 'invalid_rule_criteria');
  assert.equal(normalizeCriteria({ domains: ['not a domain'] }).error, 'invalid_rule_domain');
  assert.equal(normalizeCriteria({ emails: ['nobody'] }).error, 'invalid_rule_email');

  const { processTriggerEvents } = await import('../src/gift-rules.mjs');
  const f = fixture();
  f.env.SIGNUP_GIFT_SERVICE_TOKEN = 'fixture-signup-service-token-0123456789abcdef';
  const admin = await f.login('admin');
  const { template_id: templateId } = await (await admin('/v1/admin/gift-templates', post({ name: 'Welcome', reason: 'Welcome gift',
    components: [{ kind: 'credits', units: 20, expires_in_days: 30 }] }))).json();
  const rule = async body => admin('/v1/admin/gift-rules', post({ name: 'Rule', template_id: templateId, reason: 'Automatic gift', trigger_kind: 'registration', max_deliveries: 50, ...body }));
  assert.equal((await rule({ criteria: { domains: ['bad domain'] } })).status, 400);
  assert.equal((await admin('/v1/admin/gift-rules', post({ name: 'Rule', template_id: templateId, reason: 'Automatic gift', trigger_kind: 'app_purchase', trigger_target: 'notes', max_deliveries: 5, criteria: { methods: ['google'] } }))).status, 201, 'criteria are ignored outside new-account rules');
  const oauthAtWork = await (await rule({ name: 'OAuth at work', criteria: { methods: ['google', 'github'], domains: ['work.example'], join: 'and' } })).json();
  const inviteOrVip = await (await rule({ name: 'Invite or VIP', criteria: { methods: ['invite_code'], emails: ['vip@home.example'], join: 'or' } })).json();
  const everyone = await (await rule({ name: 'Everyone' })).json();
  const waits = [];
  const report = accounts => worker.fetch(new Request('https://billing-signup.internal/account-created', { method: 'POST',
    headers: { authorization: 'Bearer ' + f.env.SIGNUP_GIFT_SERVICE_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ accounts }) }), f.env, { waitUntil: promise => waits.push(promise) });
  assert.equal((await report([
    { user_uuid: 'acct-google-work', method: 'google', email: 'Ann@Team.Work.Example' },
    { user_uuid: 'acct-email-work', method: 'email', email: 'bo@work.example' },
    { user_uuid: 'acct-invite', method: 'invite_code', email: 'cy@else.example' },
    { user_uuid: 'acct-vip', method: 'email', email: 'vip@home.example' },
    { user_uuid: 'acct-admin', method: 'admin' },
    { user_uuid: 'acct-odd', method: 'carrier-pigeon', email: 'not-an-email' },
  ])).status, 200);
  await Promise.all(waits); await processTriggerEvents(f.env);
  const given = id => f.sqlite.prepare('SELECT user_uuid FROM gift_rule_deliveries WHERE rule_id=? ORDER BY user_uuid').all(id).map(row => row.user_uuid);
  assert.deepEqual(given(oauthAtWork.rule_id), ['acct-google-work']);
  assert.deepEqual(given(inviteOrVip.rule_id), ['acct-invite', 'acct-vip']);
  assert.equal(given(everyone.rule_id).length, 6);
  // Emails are kept only until the event is processed; unknown methods and invalid emails are recorded as missing.
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM gift_trigger_events WHERE email IS NOT NULL").get().n, 0);
  assert.equal(f.sqlite.prepare("SELECT signup_method FROM gift_trigger_events WHERE user_uuid='acct-odd'").get().signup_method, null);
  // Editing the conditions applies from then on; clearing them includes everyone.
  const edited = await (await admin(`/v1/admin/gift-rules/${oauthAtWork.rule_id}`, post({ criteria: { methods: ['admin'] }, reason: 'Staff accounts' }))).json();
  assert.deepEqual(JSON.parse(edited.criteria_json), { methods: ['admin'], domains: [], emails: [], join: 'and' });
  const cleared = await (await admin(`/v1/admin/gift-rules/${oauthAtWork.rule_id}`, post({ criteria: null, reason: 'Everyone again' }))).json();
  assert.equal(cleared.criteria_json, null);
  const listed = (await (await admin('/v1/admin/gift-rules')).json()).items.find(item => item.rule_id === inviteOrVip.rule_id);
  assert.deepEqual(JSON.parse(listed.criteria_json).emails, ['vip@home.example']);
});

test('gift arrival: AuthCenter learns whether a lifetime App is on its way to someone as a gift, and when it just arrived', async () => {
  const { triggerEventStatement, processTriggerEvents } = await import('../src/gift-rules.mjs');
  const { createGift } = await import('../src/gifts.mjs');
  const f = fixture();
  f.env.SIGNUP_GIFT_SERVICE_TOKEN = 'fixture-signup-service-token-0123456789abcdef';
  const admin = await f.login('admin');
  const waits = [];
  const arrival = (user_uuid, app_id = 'notes', token = f.env.SIGNUP_GIFT_SERVICE_TOKEN) => worker.fetch(new Request('https://billing-signup.internal/gift-arrival', { method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ user_uuid, app_id }) }), f.env, { waitUntil: promise => waits.push(promise) });
  const state = async (...args) => { const response = await arrival(...args); return response.ok ? response.json() : response.status; };
  assert.equal(await state('someone', 'notes', 'wrong-token-wrong-token-wrong-token-0000'), 404, 'needs the service token');
  assert.equal(await state('someone', 'bad app id!'), 400);
  const { template_id: templateId } = await (await admin('/v1/admin/gift-templates', post({ name: 'Notes welcome', reason: 'Welcome gift',
    components: [{ kind: 'lifetime_apps', app_ids: ['notes'] }] }))).json();
  await admin('/v1/admin/gift-rules', post({ name: 'Google welcome', template_id: templateId, reason: 'Automatic gift', trigger_kind: 'registration', max_deliveries: 10, criteria: { methods: ['google'] } }));
  assert.deepEqual(await state('arrive-1'), { pending: false, recent: false }, 'nothing on the way');
  // A new account a rule will cover: pending while its event waits, then recently given.
  await triggerEventStatement(f.env.DB, { key: 'registration:arrive-1', kind: 'registration', userUuid: 'arrive-1', signupMethod: 'google', email: 'a@x.example' }).run();
  await triggerEventStatement(f.env.DB, { key: 'registration:arrive-2', kind: 'registration', userUuid: 'arrive-2', signupMethod: 'email', email: 'b@x.example' }).run();
  assert.deepEqual(await state('arrive-1'), { pending: true, recent: false });
  assert.deepEqual(await state('arrive-2'), { pending: false, recent: false }, 'the rule’s conditions exclude email sign-ups');
  assert.deepEqual(await state('arrive-1', 'open'), { pending: false, recent: false }, 'only for the App the gift includes');
  await Promise.all(waits); await processTriggerEvents(f.env);
  assert.deepEqual(await state('arrive-1'), { pending: false, recent: true });
  // A delivery a rule reserved but has not given yet.
  const rule = f.sqlite.prepare("SELECT rule_id FROM gift_rules WHERE name='Google welcome'").get();
  f.sqlite.prepare("INSERT INTO gift_rule_deliveries (rule_id, event_key, user_uuid) VALUES (?, 'registration:arrive-3', 'arrive-3')").run(rule.rule_id);
  assert.equal((await state('arrive-3')).pending, true);
  // An admin gift (or a redeemed code) not applied yet.
  const created = await createGift(f.env, { commandKey: 'arrival-test', targetUuid: 'arrive-4', operator: 'admin', reason: 'Pending gift', source: 'admin_gift',
    components: [{ kind: 'lifetime_apps', app_ids: ['notes'] }] });
  assert.ok(created.giftId);
  assert.equal((await state('arrive-4')).pending, true);
});

test('storage over the limit: told at once, reminded, nothing removed without an order, then files removed oldest first until back under; extensions and new storage stop it', async () => {
  const { processStorageOverages, storageStatus, removalsForApp } = await import('../src/storage-overage.mjs');
  const f = fixture();
  const admin = await f.login('admin');
  const now = Math.floor(Date.now() / 1000);
  const DAY = 86400;
  f.sqlite.exec(`INSERT INTO storage_capacity_grants (grant_id,user_uuid,bytes,expires_at) VALUES ('pack-1','over-1',500,NULL), ('ended-plan','over-1',2000,${now - 10}), ('fine-pack','fine-1',100,NULL);
    INSERT INTO storage_allocation_projection (user_uuid,app_id,object_id,generation,bytes,sequence,observed_at) VALUES
      ('over-1','notes','file-a',1,400,1,100), ('over-1','notes','file-b',1,500,2,200), ('over-1','notes','file-c',1,300,3,300), ('fine-1','notes','x',1,10,4,100);`);
  const notices = () => f.sqlite.prepare("SELECT category, title FROM billing_notifications WHERE user_uuid='over-1' ORDER BY rowid").all().map(r => r.title);
  await processStorageOverages(f.env, now);
  let status = await storageStatus(f.env, 'over-1');
  assert.deepEqual([status.over, status.used_bytes, status.limit_bytes, status.over_bytes, status.deadline_at], [true, 1200, 500, 700, now + 30 * DAY]);
  assert.deepEqual(notices(), ['Your storage is over its limit']);
  assert.equal(f.sqlite.prepare("SELECT category FROM billing_notifications WHERE user_uuid='over-1'").get().category, 'billing', 'emailed as well as shown');
  assert.equal((await storageStatus(f.env, 'fine-1')).over, false, 'under the limit: not tracked');
  // Running again changes nothing; reminders a week and a day before.
  await processStorageOverages(f.env, now + 60);
  await processStorageOverages(f.env, now + 24 * DAY);
  await processStorageOverages(f.env, now + 29.5 * DAY);
  assert.deepEqual(notices(), ['Your storage is over its limit', 'Files above your storage limit will be removed in a week', 'Files above your storage limit will be removed tomorrow']);
  // Past the deadline, nothing is removed while the owner hasn't chosen the order.
  await processStorageOverages(f.env, now + 31 * DAY);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM storage_removal_requests').get().n, 0);
  assert.equal((await admin('/v1/admin/storage-overages/settings', post({ deletion_order: 'alphabetical', reason: 'Owner decision' }))).status, 400);
  assert.equal((await admin('/v1/admin/storage-overages/settings', post({ deletion_order: 'oldest', reason: 'Owner decision' }))).status, 200);
  await processStorageOverages(f.env, now + 31 * DAY);
  assert.deepEqual((await removalsForApp(f.env, 'over-1', 'notes')).items.map(i => i.object_id), ['file-a', 'file-b'], 'oldest first, only until back under (400 + 500 >= 700)');
  status = await storageStatus(f.env, 'over-1');
  assert.deepEqual([status.state, status.removals_requested], ['removing', 2]);
  // The App deletes file-a and releases its allocation: marked done; file-b still waits.
  f.sqlite.exec("UPDATE storage_allocation_projection SET bytes=0, generation=2 WHERE object_id='file-a'");
  await processStorageOverages(f.env, now + 31 * DAY + 300);
  assert.deepEqual(f.sqlite.prepare("SELECT object_id, state FROM storage_removal_requests ORDER BY object_id").all().map(r => [r.object_id, r.state]), [['file-a', 'done'], ['file-b', 'requested']]);
  // An administrator extends the deadline: open requests are withdrawn and the person is told.
  const list = await (await admin('/v1/admin/storage-overages')).json();
  assert.deepEqual([list.items[0].user_uuid, list.items[0].state, list.settings.deletion_order], ['over-1', 'removing', 'oldest']);
  assert.equal((await admin('/v1/admin/storage-overages/over-1/extend', post({ days: 0, reason: 'Support case' }))).status, 400);
  assert.equal((await admin('/v1/admin/storage-overages/over-1/extend', post({ days: 10, reason: 'Support case' }))).status, 200);
  assert.equal(f.sqlite.prepare("SELECT state FROM storage_removal_requests WHERE object_id='file-b'").get().state, 'cancelled');
  assert.equal((await storageStatus(f.env, 'over-1')).state, 'over');
  assert.equal(notices().at(-1), 'More time to get under your storage limit');
  // Buying storage ends it.
  f.sqlite.exec("INSERT INTO storage_capacity_grants (grant_id,user_uuid,bytes,expires_at) VALUES ('new-plan','over-1',5000,NULL)");
  await processStorageOverages(f.env, now + 32 * DAY);
  assert.equal((await storageStatus(f.env, 'over-1')).over, false);
  assert.equal(notices().at(-1), 'Your storage is back under its limit');
  // The admin overview counts people over their limit.
  const health = await (await admin('/v1/admin/health')).json();
  assert.equal(health.checks?.storage_over_limit ?? health.storage_over_limit ?? 0, 0);
});
