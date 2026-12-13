// Runs the sample Worker with an in-memory D1 and a simulated AuthCenter app-config (no real credentials).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { build } from 'esbuild';

const origin = 'https://sample.example.invalid';
const credential = 'sample-service-credential-0123456789abcdef';

async function loadWorker() {
  const out = await build({ entryPoints: [new URL('../src/worker.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], bundle: true, format: 'esm', write: false, platform: 'neutral',
    alias: { '@aryuki-dev/mcp-auth': '../../packages/mcp-auth/dist/index.js', '@aryuki-dev/auth-sdk': '../../packages/auth-sdk/dist/index.js',
      '@aryuki-dev/billing-sdk': '../../packages/billing-sdk/dist/index.js', '@aryuki-dev/shared-types': '../../packages/shared-types/dist/index.js' },
    absWorkingDir: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
  return (await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'))).default;
}

function d1() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['0001_init.sql', '0002_revoked_grant_version.sql']) sqlite.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  const st = (sql, args = []) => ({ sql, args, bind: (...v) => st(sql, v), first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }), run: async () => ({ meta: sqlite.prepare(sql).run(...args) }) });
  return { prepare: sql => st(sql), batch: async list => list.map(i => sqlite.prepare(i.sql).run(...i.args)), sqlite };
}

test('sample Worker: protected resource metadata, 401 challenge, signed revocation events, privacy page', async () => {
  globalThis.fetch = async (url) => String(url).endsWith('/v2/auth/app-config')
    ? Response.json({ mcp: [{ resource: origin + '/mcp', status: 'active', revision: 1, scopes_supported: ['mcp-sample:items:read'], initial_scopes: ['mcp-sample:items:read'], tools: [], implies: {} }] })
    : new Response('unexpected', { status: 500 });
  const worker = await loadWorker();
  const db = d1();
  const env = { DB: db, APP_ID: 'mcp-sample', AUTH_ISSUER: 'https://accounts.example.invalid', BILLING_ORIGIN: 'https://billing.example.invalid', PUBLIC_ORIGIN: origin,
    SERVICE_CREDENTIAL: credential, SESSION_KEY: 'x'.repeat(40) };
  const ctx = { waitUntil() {} };
  const call = (path, init) => worker.fetch(new Request(origin + path, init), env, ctx);
  const prm = await (await call('/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(prm.resource, origin + '/mcp');
  assert.deepEqual(prm.authorization_servers, ['https://accounts.example.invalid']);
  const anon = await call('/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }) });
  assert.equal(anon.status, 401);
  assert.match(anon.headers.get('www-authenticate'), /scope="mcp-sample:items:read"/);
  const body = JSON.stringify({ event_id: 'e', event: 'grant_revoked', grant_id: 'g-1', grant_version: 2, not_after: Math.floor(Date.now() / 1000) + 600, occurred_at: 1 });
  assert.equal((await call('/.well-known/mcp-auth/events', { method: 'POST', body, headers: { 'x-mcp-auth-signature': 'sha256=bad' } })).status, 401);
  const keyText = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential))).toString('base64url');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(keyText), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))).toString('base64url');
  assert.equal((await call('/.well-known/mcp-auth/events', { method: 'POST', body, headers: { 'x-mcp-auth-signature': 'sha256=' + sig } })).status, 204);
  assert.ok(db.sqlite.prepare("SELECT 1 FROM revoked_grants WHERE grant_id='g-1'").get());
  assert.equal((await call('/privacy')).status, 200);
  assert.equal((await call('/items', { method: 'POST', headers: { origin: 'https://evil.example.invalid' } })).status, 403);
});
