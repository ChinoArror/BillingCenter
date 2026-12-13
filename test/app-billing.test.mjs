import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index.mjs';
import { UserQuota } from '../src/quota/user-quota.mjs';
import { windowView } from '../src/app-billing.mjs';

// Read-only Billing capabilities for one App (design/mcp-authorization 15). AuthCenter is simulated.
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
      // SubApp introspection: "read.<uuid>" models an MCP delegated token carrying only billing:read.
      assert.equal(request.headers.get('x-aryuki-service-authorization'), appService);
      const token = request.headers.get('authorization')?.slice(7) ?? '';
      if (!token.startsWith('read.')) return Response.json({ code: 'invalid_token' }, { status: 401 });
      if (body.required_scope !== 'billing:read') return Response.json({ code: 'insufficient_scope' }, { status: 403 });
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


const forbidden = ['total_tokens', 'input_tokens', 'output_tokens', 'cached_tokens', 'thinking_tokens', 'billed_units', 'unit_amount', 'currency', 'limit_units', 'used', 'reserved_units', 'plan_units'];
function assertNoForbidden(value, path = '') {
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) {
    if (path.includes('meters')) continue;
    assert.ok(!forbidden.includes(k), 'forbidden field ' + path + '.' + k);
    assertNoForbidden(v, path + '.' + k);
  }
}

test('AI windows are emitted as percentages, status and reset time only', () => {
  assert.deepEqual(windowView({ remaining_percent: 40, resets_at: '2026-12-13T05:00:00.000Z', included: true, used: 60, limit: 100 }),
    { remaining_percent: 40, consumed_percent: 60, status: 'available', resets_at: '2026-12-13T05:00:00.000Z' });
  assert.equal(windowView({ remaining_percent: 0, included: true }).status, 'exhausted');
  assert.equal(windowView({ included: false }).status, 'not_included');
});

test('App-scoped Billing reads: own App only, read capability only, no prices, no AI amounts', async () => {
  const f = fixture();
  f.sqlite.exec(`INSERT INTO billing_app_version_commands (operation_id, app_id, revision, config_json) VALUES ('op-notes-1','notes',1,'{"resource_meters":["ai"]}')`);
  f.sqlite.exec(`INSERT INTO app_entitlements (entitlement_id, user_uuid, app_id, source, source_event_id, permanent) VALUES ('ent-1','user-r','notes','purchase','evt-1',1)`);
  f.sqlite.exec(`INSERT INTO ai_usage_facts (app_id,user_uuid,operation_id,model_code,recorded_at,result,total_tokens,billed_units) VALUES ('notes','user-r','op-1','model-a',${Math.floor(Date.now() / 1000) - 3600},'succeeded',1200,5000)`);
  const read = (path, token = 'read.user-r') => f.call(path, { headers: { authorization: 'Bearer ' + token, 'x-aryuki-service-authorization': appService } });
  const status = await (await read('/v1/apps/notes/me/billing-status')).json();
  assert.equal(status.access.has_access, true);
  assert.equal(status.access.permanent, true);
  assertNoForbidden(status);
  const allowance = await (await read('/v1/apps/notes/me/allowance')).json();
  assert.equal(allowance.ai.shared_across_apps, true);
  assert.deepEqual(Object.keys(allowance.ai.session).sort(), ['consumed_percent', 'remaining_percent', 'resets_at', 'status']);
  assertNoForbidden(allowance);
  const history = await (await read('/v1/apps/notes/me/usage-history?kind=ai')).json();
  assert.equal(history.items[0].requests, 1);
  assertNoForbidden(history);
  assert.equal((await read('/v1/apps/notes/me/usage-history?kind=ai&from=0&to=99999999')).status, 400);
  const storage = await (await read('/v1/apps/notes/me/storage')).json();
  assert.ok('account_limit_bytes' in storage);
  assert.equal((await read('/v1/apps/notes/me/meters')).status, 200);
  assert.equal((await read('/v1/apps/notes/me/billing-status', 'nope')).status, 401);
  // A read-only token is refused by every write path.
  const write = (path, body) => f.call(path, { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer read.user-r', 'x-aryuki-service-authorization': appService,
    'content-type': 'application/json', 'idempotency-key': 'op-write-0001' } });
  assert.equal((await write('/v1/meters/reserve', { app_id: 'notes', meter_code: 'exports', operation_id: 'op-write-0001', quantity: 1 })).status, 403);
  assert.notEqual((await f.call('/v1/apps/notes/me/billing-status', { method: 'POST', headers: { authorization: 'Bearer read.user-r', 'x-aryuki-service-authorization': appService } })).status, 200);
  f.sqlite.close();
});
