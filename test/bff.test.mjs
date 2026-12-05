import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index.mjs';

const billing = 'https://billing.example.invalid';
const accounts = 'https://accounts.example.invalid';
const userId = 'user-a';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['0001_billing_core.sql','0004_account_service.sql']) {
    sqlite.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  }
  let revoked = false;
  const calls = [];
  const env = {
    AUTH_BROWSER_ORIGIN: accounts, AUTH_SERVER_ORIGIN: accounts,
    BILLING_BFF_KEY: 'isolated-fixture-billing-bff-sealing-key', BILLING_AUTH_SERVICE_TOKEN: 'isolated-fixture-billing-service-token',
    DB: { prepare(sql) { return { bind(...args) { return {
      async first() { return sqlite.prepare(sql).get(...args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...args) }; },
      async run() { return { meta: sqlite.prepare(sql).run(...args) }; },
    }; } }; } },
    AUTH_SERVICE: { async fetch(request) {
      assert.equal(request.headers.get('x-aryuki-service-authorization'), 'Bearer ' + env.BILLING_AUTH_SERVICE_TOKEN);
      const path = new URL(request.url).pathname;
      const body = await request.json();
      assert.equal(body.client_id, 'billing');
      calls.push({path, body});
      if (path.endsWith('/token')) return Response.json({access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:900,token_type:'Bearer'});
      if (path.endsWith('/revoke')) { revoked = true; return new Response(null,{status:204}); }
      return revoked ? Response.json({code:'invalid_token'},{status:401})
        : Response.json({ active:true, sub:userId, client_id:'billing', sid:'grant-a' });
    } },
  };
  return { sqlite, calls, env, call(path, init) { return worker.fetch(new Request(billing + path, init), env); } };
}

test('Billing login validates callback state, keeps provider tokens out of cookies and isolates account reads', async () => {
  const f = fixture();
  try {
    assert.equal((await f.call('/v1/me/entitlements')).status,401);
    assert.equal((await f.call('/auth/login?return_to=//foreign.example')).status,400);
    const start = await f.call('/auth/login?return_to=%2F%23entitlements');
    assert.equal(start.status,302);
    const target = new URL(start.headers.get('location'));
    assert.equal(target.origin, accounts);
    assert.equal(target.searchParams.get('redirect_uri'), billing + '/auth/callback');
    const browser = start.headers.get('set-cookie').split(';')[0];
    const bad = await f.call('/auth/callback?code=another-code&state=bogus', { headers:{cookie:browser} });
    assert.equal(bad.status,400);
    const path = '/auth/callback?' + new URLSearchParams({code:'fixture-code-0123456789',state:target.searchParams.get('state')});
    const callback = await f.call(path,{headers:{cookie:browser}});
    assert.equal(callback.status,302);
    assert.equal(callback.headers.get('location'),'/#entitlements');
    const cookie = callback.headers.getSetCookie().find(v=>v.startsWith('__Host-billing_session=')).split(';')[0];
    assert.doesNotMatch(cookie,/fixture-access|fixture-refresh/);
    assert.equal((await f.call(path,{headers:{cookie:browser}})).status,400);
    f.sqlite.exec(`INSERT INTO registered_apps VALUES ('permanent',1,'subscription','active'),('free',1,'free','active');
      INSERT INTO app_entitlements (entitlement_id,user_uuid,app_id,source,source_event_id,permanent)
      VALUES ('mine','user-a','permanent','legacy_access','migration-a',1),('theirs','user-b','permanent','purchase','order-b',1);`);
    const entitlements = await f.call('/v1/me/entitlements?user_uuid=user-b',{headers:{cookie}});
    assert.equal(entitlements.status,200);
    const {items} = await entitlements.json();
    assert.ok(items.some(item=>item.entitlement_id==='mine' && item.permanent));
    assert.ok(items.some(item=>item.app_id==='free' && item.access));
    assert.ok(items.every(item=>item.entitlement_id!=='theirs'));
    assert.equal((await f.call('/auth/logout',{method:'POST',headers:{cookie,origin:'https://foreign.example'}})).status,403);
    assert.equal((await f.call('/auth/logout',{method:'POST',headers:{cookie,origin:billing}})).status,204);
    assert.equal((await f.call('/v1/me/session',{headers:{cookie}})).status,401);
  } finally { f.sqlite.close(); }
});
