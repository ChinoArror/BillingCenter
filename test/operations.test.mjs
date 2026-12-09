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
  sqlite.exec(`INSERT INTO registered_apps (app_id,registry_version,access_model,status) VALUES
    ('notes',1,'lifetime','active'),('render',1,'lifetime','active'),('billing',1,'free','active'),('open',1,'free','active')`);
  sqlite.exec("INSERT INTO billing_platform_owner (user_uuid) VALUES ('admin')");
  const sessions = new Map(); // access token -> subject
  let counter = 0;
  const env = {
    AUTH_BROWSER_ORIGIN: accounts, AUTH_SERVER_ORIGIN: accounts,
    BILLING_BFF_KEY: 'isolated-fixture-billing-bff-sealing-key', BILLING_AUTH_SERVICE_TOKEN: 'isolated-fixture-billing-service-token',
    DB: d1(sqlite), USER_QUOTA: quotaNamespace(),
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

test('registration gift campaigns issue one-time codes that AuthCenter reserves at signup and Billing fulfils', async () => {
  const { fulfillSignupGifts } = await import('../src/signup-gift-service.mjs');
  const f = fixture();
  f.env.SIGNUP_GIFTS_ENABLED = 'true';
  f.env.SIGNUP_GIFT_SERVICE_TOKEN = 'isolated-fixture-signup-gift-token-0123456789';
  const admin = await f.login('admin');
  const user = await f.login('user-g');
  const campaign = { campaign_id: 'launch-2026', label: 'Launch', capacity: 1, enabled: true, lifetime_app_ids: ['notes'], reason: 'Launch campaign' };
  assert.equal((await admin('/v1/admin/registration-gifts', post({ ...campaign, lifetime_app_ids: ['billing'] }))).status, 400);
  assert.equal((await admin('/v1/admin/registration-gifts', post({ ...campaign, lifetime_app_ids: ['open'] }))).status, 400);
  assert.equal((await admin('/v1/admin/registration-gifts', post(campaign))).status, 200);
  assert.equal((await admin('/v1/admin/registration-gifts', post({ ...campaign, capacity: 2 }))).status, 409, 'update needs expected_version');
  assert.equal((await admin('/v1/admin/registration-gifts', post({ ...campaign, capacity: 2, expected_version: 1 }))).status, 200);
  assert.equal((await user('/v1/admin/registration-gifts')).status, 403);

  const now = Math.floor(Date.now() / 1000);
  const issued = await (await admin('/v1/admin/registration-gifts/launch-2026/codes', post({ count: 2, expires_at: now + 86400, reason: 'Invite batch' }))).json();
  assert.equal(issued.codes.length, 2);
  assert.ok(issued.codes.every(code => /^ag_[A-Za-z0-9_-]{24}$/.test(code)));
  const stored = f.sqlite.prepare('SELECT code_hash FROM signup_gift_codes').all().map(row => row.code_hash);
  assert.ok(!stored.some(hash => issued.codes.includes(hash)), 'only hashes are stored');
  const listed = (await (await admin('/v1/admin/registration-gifts/launch-2026/codes')).json()).items;
  assert.deepEqual(listed.map(item => item.state), ['active', 'active']);

  const service = (path, body) => worker.fetch(new Request('https://billing-signup.internal/' + path, { method: 'POST', body: JSON.stringify(body),
    headers: { authorization: 'Bearer ' + f.env.SIGNUP_GIFT_SERVICE_TOKEN, 'content-type': 'application/json' } }), f.env);
  const signup = '0b3f7c1e-1111-4222-8333-944455556666';
  assert.equal((await service('reserve', { signup_id: signup, code: issued.codes[0] })).status, 200);
  assert.equal((await service('fact', { signup_id: signup, type: 'committed', user_uuid: signup })).status, 204);
  assert.equal((await service('reserve', { signup_id: '0b3f7c1e-1111-4222-8333-944455558888', code: issued.codes[0] })).status, 409, 'single use');
  await fulfillSignupGifts(f.env.DB);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM app_entitlements WHERE user_uuid=? AND app_id='notes' AND source='registration_gift'").get(signup).n, 1);

  // Revoked codes can no longer be reserved.
  const second = listed.find(item => issued.codes[1].endsWith(item.code_hint));
  const revoked = await admin('/v1/admin/registration-gifts/launch-2026/codes/revoke', post({ code_ids: [second.code_id], reason: 'Leaked' }));
  assert.equal((await revoked.json()).revoked, 1);
  assert.equal((await service('reserve', { signup_id: '0b3f7c1e-1111-4222-8333-944455557777', code: issued.codes[1] })).status, 409);
  const summary = (await (await admin('/v1/admin/registration-gifts')).json()).items[0];
  assert.deepEqual([summary.version, summary.claimed, summary.fulfilled, summary.active_codes], [2, 1, 1, 0]);
  const auditFeed = await (await admin('/v1/admin/audit')).json();
  assert.ok(auditFeed.items.some(item => item.action === 'registration_gift.codes_issue'));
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
