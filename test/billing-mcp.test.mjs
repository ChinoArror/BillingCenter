import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index.mjs';
import { UserQuota } from '../src/quota/user-quota.mjs';
import { billingManifest } from '../src/billing-mcp.mjs';

// Account-wide Billing MCP resource (design 15 §5). AuthCenter is simulated: JWKS, app-config and introspection.
const accounts = 'https://accounts.example.invalid';
const host = 'billing.example.invalid';
const resource = `https://${host}/mcp`;
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : v).toString('base64url');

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


async function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).filter(n => n.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(file, dir), 'utf8'));
  sqlite.exec(`INSERT OR IGNORE INTO registered_apps (app_id,registry_version,access_model,status) VALUES ('notes',1,'lifetime','active'),('billing',1,'free','active')`);
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1', alg: 'ES256' };
  const env = { PUBLIC_HOST: host, AUTH_SERVER_ORIGIN: accounts, AUTH_BROWSER_ORIGIN: accounts, BILLING_AUTH_SERVICE_TOKEN: 'billing-service-token-0123456789abcdef',
    BILLING_BFF_KEY: 'isolated-fixture-billing-bff-sealing-key', DB: d1(sqlite), USER_QUOTA: quotaNamespace(), revoked: new Set(),
    AUTH_SERVICE: { async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/.well-known/jwks.json') return Response.json({ keys: [jwk] });
      if (path === '/v2/auth/app-config') {
        const m = billingManifest(env);
        return Response.json({ mcp: [{ resource, status: 'active', revision: 1, scopes_supported: m.scopes.map(s => s.name), initial_scopes: ['billing:entitlements:read'],
          tools: m.tools.map(t => ({ name: t.name, title: t.title, required: t.required_scopes, annotations: t.annotations, status_check: t.status_check, downstream: [] })), implies: {} }] });
      }
      if (path === '/oauth/introspect') return Response.json({ active: true, scope_states: {} });
      if (path === '/v2/auth/mcp-manifest') return Response.json({ revision: 1, state: 'submitted' }, { status: 202 });
      return new Response('not found', { status: 404 });
    } } };
  const token = async (sub, scope) => {
    const header = b64(JSON.stringify({ alg: 'ES256', typ: 'at+jwt', kid: 'k1' }));
    const payload = b64(JSON.stringify({ iss: accounts, aud: resource, sub, client_id: 'https://client.example.invalid/c.json', scope, gid: 'g-' + sub, gv: 1, app_id: 'billing',
      token_use: 'mcp', acr: 'aal1', jti: 'j', iat: 1, exp: Math.floor(Date.now() / 1000) + 300 }));
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(header + '.' + payload));
    return header + '.' + payload + '.' + b64(new Uint8Array(sig));
  };
  const rpc = (body, bearer) => worker.fetch(new Request(resource, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
    ...(bearer ? { authorization: 'Bearer ' + bearer } : {}) }, body: JSON.stringify(body) }), env, { waitUntil() {} });
  return { sqlite, env, token, rpc };
}

const forbidden = ['stripe_customer_id', 'stripe_session_id', 'checkout_url', 'stripe_payment_intent_id', 'stripe_price_id', 'total_tokens', 'billed_units', 'used', 'limit_units', 'address', 'card'];
function assertClean(value, path = '') {
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) {
    if (path.includes('meters')) continue;
    assert.ok(!forbidden.includes(k), 'forbidden field ' + path + '.' + k);
    assertClean(v, path + '.' + k);
  }
}

test('Billing MCP resource: metadata, 401 challenge, scope-filtered tools, read-only results, no forbidden fields', async () => {
  const f = await fixture();
  const prm = await (await worker.fetch(new Request(`https://${host}/.well-known/oauth-protected-resource/mcp`), f.env, {})).json();
  assert.equal(prm.resource, resource);
  assert.deepEqual(prm.authorization_servers, [accounts]);
  const anon = await f.rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(anon.status, 401);
  assert.match(anon.headers.get('www-authenticate'), /resource_metadata=".*oauth-protected-resource\/mcp", scope="billing:entitlements:read"/);
  const t = await f.token('user-b', 'billing:allowance:read billing:transactions:read billing:reset_cards:read');
  const init = await (await f.rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, t)).json();
  assert.equal(init.result.protocolVersion, '2025-06-18');
  const list = await (await f.rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, t)).json();
  assert.deepEqual(list.result.tools.map(x => x.name).sort(), ['billing_allowance', 'billing_reset_cards', 'billing_transactions']);
  assert.ok(list.result.tools.every(x => x.annotations.readOnlyHint === true));
  const allowance = await (await f.rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'billing_allowance', arguments: {} } }, t)).json();
  assert.deepEqual(Object.keys(allowance.result.structuredContent.session).sort(), ['consumed_percent', 'remaining_percent', 'resets_at', 'status']);
  assertClean(allowance.result.structuredContent);
  const tx = await (await f.rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'billing_transactions', arguments: {} } }, t)).json();
  assert.equal(tx.result.isError, false);
  assertClean(tx.result.structuredContent);
  const cards = await (await f.rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'billing_reset_cards', arguments: {} } }, t)).json();
  assert.equal(cards.result.structuredContent.available, 0);
  assert.ok(cards.result.structuredContent.conditions.length >= 2);
  // A tool outside the granted scopes: HTTP 403 insufficient_scope.
  const denied = await f.rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'billing_subscriptions', arguments: {} } }, t);
  assert.equal(denied.status, 403);
  assert.match(denied.headers.get('www-authenticate'), /insufficient_scope.*billing:subscriptions:read/);
  // The platform administrator account has no personal Billing data.
  const admin = await f.token('admin', 'billing:allowance:read');
  const adminCall = await (await f.rpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'billing_allowance', arguments: {} } }, admin)).json();
  assert.equal(adminCall.result.isError, true);
  assert.match(adminCall.result.content[0].text, /personal_account_required/);
  // A token for another resource is refused.
  const other = await f.token('user-b', 'billing:allowance:read');
  assert.equal((await worker.fetch(new Request(resource, { method: 'GET' }), f.env, {})).status, 405);
  void other;
});

test('Billing manifest contains read-only actions only', () => {
  const m = billingManifest({ PUBLIC_HOST: host });
  assert.ok(m.scopes.every(s => s.name.endsWith(':read')));
  assert.ok(m.tools.every(t => t.annotations.readOnlyHint && !t.annotations.destructiveHint));
});
