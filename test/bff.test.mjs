import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index.mjs';

const billing = 'https://billing.example.invalid';
const accounts = 'https://accounts.example.invalid';
const userId = 'user-a';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['0001_billing_core.sql', '0003_catalog.sql', '0004_account_service.sql', '0007_catalog_presentation.sql']) {
    sqlite.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  }
  // Entitlement reads take the App display name from the latest registry command (0012); the subset only needs the table.
  sqlite.exec(`CREATE TABLE billing_app_version_commands (operation_id TEXT PRIMARY KEY, app_id TEXT NOT NULL, revision INTEGER NOT NULL,
    config_json TEXT NOT NULL CHECK(json_valid(config_json)), applied_at INTEGER NOT NULL DEFAULT(unixepoch()), UNIQUE(app_id,revision))`);
  // V2.4 0020 adds columns to tables this subset fixture owns; statements for tables outside the subset are skipped.
  for (const statement of readFileSync(new URL('../migrations/0020_subscriptions_pricing_ai_models.sql', import.meta.url), 'utf8').split(/;\s*\n/)) {
    try { sqlite.exec(statement); } catch (error) { if (!/no such table/.test(String(error.message))) throw error; }
  }
  for (const statement of readFileSync(new URL('../migrations/0029_gift_library.sql', import.meta.url), 'utf8').split(/;\s*\n/)) {
    try { sqlite.exec(statement); } catch (error) { if (!/no such table|already exists|UNIQUE/.test(String(error.message))) throw error; }
  }
  for (const statement of readFileSync(new URL('../migrations/0033_custom_products.sql', import.meta.url), 'utf8').split(/;\s*\n/)) {
    try { sqlite.exec(statement); } catch (error) { if (!/no such table|already exists|UNIQUE/.test(String(error.message))) throw error; }
  }
  for (const statement of readFileSync(new URL('../migrations/0037_platform_plans.sql', import.meta.url), 'utf8').split(/;\s*\n/)) {
    try { if (statement.trim()) sqlite.exec(statement); } catch (error) { if (!/no such table|duplicate column|already exists/.test(String(error.message))) throw error; }
  }
  let revoked = false;
  const calls = [];
  const env = {
    AUTH_BROWSER_ORIGIN: accounts, AUTH_SERVER_ORIGIN: accounts,
    STRIPE_ACCOUNT_ID: 'acct_fixture', STRIPE_WEBHOOK_MODE: 'test',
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

test('the workspace entry redirects before serving HTML and validates named destinations', async () => {
  const f=fixture();
  try {
    const entry=await f.call('/user?view=transactions');
    assert.equal(entry.status,302);
    const authorize=new URL(entry.headers.get('location'));
    assert.equal(authorize.origin,accounts);
    assert.equal(await entry.text(),'');
    const request='/auth/callback?'+new URLSearchParams({code:'fixture-code',state:authorize.searchParams.get('state')});
    const login=await f.call(request,{headers:{cookie:entry.headers.get('set-cookie').split(';')[0]}});
    assert.equal(login.headers.get('location'),'/user/user-a/transactions');
    const session=login.headers.getSetCookie().find(line=>line.startsWith('__Host-billing_session=')).split(';')[0];
    assert.equal((await f.call('/user',{headers:{cookie:session}})).headers.get('location'),'/user/user-a');
    assert.equal((await f.call('/user?view='+encodeURIComponent('https://foreign.example'))).status,400);
    const failure=await f.call('/auth/callback?code=untrusted-oauth-data',{headers:{accept:'text/html'}});
    assert.equal(failure.status,303);
    assert.doesNotMatch(failure.headers.get('location'), /untrusted|code=/);
  } finally { f.sqlite.close(); }
});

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
    f.sqlite.exec(`INSERT OR IGNORE INTO registered_apps VALUES ('permanent',1,'subscription','active'),('free',1,'free','active');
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

test('catalog admin independently configures listing and detail with scope checks, revisions and audit', async () => {
  const f = fixture();
  try {
    f.sqlite.exec(`INSERT INTO products (product_id,app_id,name,description,kind,generation,state,stripe_account,stripe_mode,stripe_product_id) VALUES ('sample',NULL,'Base title','Base description','lifetime_access',1,'live','acct_fixture','test','prod_example');
      INSERT INTO prices (price_code,version,product_id,product_generation,currency,unit_amount,billing_interval,stripe_account,stripe_mode,stripe_price_id,active) VALUES ('sample-offer',1,'sample',1,'hkd',950,NULL,'acct_fixture','test','price_example',1);`);
    const start = await f.call('/auth/login');
    const browser = start.headers.get('set-cookie').split(';')[0];
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const login = await f.call('/auth/callback?' + new URLSearchParams({ code:'fixture-code', state }), { headers:{ cookie:browser } });
    const cookie = login.headers.getSetCookie().find(line=>line.startsWith('__Host-billing_session=')).split(';')[0];
    const adminPath = '/v1/admin/catalog/products';
    assert.equal((await f.call(adminPath,{headers:{cookie}})).status,403);
    f.sqlite.exec("INSERT INTO billing_admin_roles(user_uuid,scope) VALUES ('user-a','catalog:write')");
    const initial = await (await f.call(adminPath,{headers:{cookie}})).json();
    assert.equal(initial.items[0].presentation.revision,0);
    assert.equal((await (await f.call('/v1/me/session',{headers:{cookie}})).json()).catalog_admin,true);
    const payload = { revision:0,
      listing:{visible:true,title:'Card title',summary:'Card summary',image_url:'',badge:'New',position:-1},
      detail:{visible:true,title:'Full title',summary:'Full summary',body:'Line 1\n\nLine 2',images:[],features:['One detail']},
    };
    const update = (body,origin=billing) => f.call(adminPath + '/sample',{method:'PUT',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await update(payload,'https://another.example.invalid')).status,403);
    assert.equal((await update({...payload,listing:{...payload.listing,image_url:'https://another.example.invalid/image.png'}})).status,400);
    assert.equal((await update(payload)).status,200);
    assert.equal((await update(payload)).status,409);
    const listed = await (await f.call('/v1/catalog')).json();
    assert.equal(listed.items[0].name,'Card title');
    assert.equal(listed.items[0].listing_badge,'New');
    assert.equal(listed.items[0].detail_json,undefined);
    const detail = await (await f.call('/v1/catalog/products/sample')).json();
    assert.equal(detail.title,'Full title');
    assert.equal(detail.body,'Line 1\n\nLine 2');
    assert.equal(detail.offers[0].unit_amount,950);
    assert.equal((await update({...payload,revision:1,listing:{...payload.listing,visible:false}})).status,200);
    assert.deepEqual((await (await f.call('/v1/catalog')).json()).items,[]);
    assert.equal((await f.call('/v1/catalog/products/sample')).status,200);
    assert.equal(f.sqlite.prepare('SELECT count(*) AS count FROM catalog_presentation_audit').get().count,2);
  } finally { f.sqlite.close(); }
});
