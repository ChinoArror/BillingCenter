import assert from 'node:assert/strict';
import test from 'node:test';
import { ActivityReporter, authorizeTool, billingTools, createVerifier, Denylist, McpAuthError, metadataUrl, protectedResourceMetadata, reauthorizationGuidance, StatusChecker, unauthorized, verifyRevocationEvent, visibleTools } from '../packages/mcp-auth/dist/index.js';

const issuer = 'https://accounts.example.invalid';
const config = {
  resource: 'https://notes.example.invalid/mcp', status: 'active', revision: 3,
  scopes_supported: ['notes:documents:read', 'notes:documents:update', 'notes:documents:delete', 'offline_access'],
  initial_scopes: ['notes:documents:read'],
  implies: { 'notes:documents:update': ['notes:documents:read'] },
  tools: [
    { name: 'search_notes', title: 'Search', required: { all: ['notes:documents:read'] }, annotations: { readOnlyHint: true, destructiveHint: false }, status_check: 'none', downstream: [] },
    { name: 'delete_note', title: 'Delete', required: { all: ['notes:documents:delete'] }, annotations: { readOnlyHint: false, destructiveHint: true }, status_check: 'sync', downstream: [] },
  ],
};
const b64 = (bytes) => Buffer.from(bytes).toString('base64url');

async function keyPair() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { pair, jwks: { keys: [{ ...jwk, kid: 'k1', alg: 'ES256', use: 'sig' }] } };
}
async function sign(pair, payload, header = { alg: 'ES256', typ: 'at+jwt', kid: 'k1' }) {
  const input = b64(JSON.stringify(header)) + '.' + b64(JSON.stringify(payload));
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(input));
  return input + '.' + b64(new Uint8Array(signature));
}
const claims = (extra = {}) => ({ iss: issuer, aud: config.resource, sub: 'user-1', client_id: 'https://client.example.invalid/c.json', scope: 'notes:documents:update',
  gid: 'g-1', gv: 1, app_id: 'notes', token_use: 'mcp', acr: 'aal1', jti: 'j', iat: 1000, exp: Math.floor(Date.now() / 1000) + 300, ...extra });

test('protected resource metadata and challenges follow RFC 9728 and the MCP rules', () => {
  const doc = protectedResourceMetadata({ config, issuer, name: 'Notes' });
  assert.equal(doc.resource, 'https://notes.example.invalid/mcp');
  assert.deepEqual(doc.authorization_servers, [issuer]);
  assert.ok(!doc.scopes_supported.includes('offline_access'));
  assert.equal(metadataUrl(config.resource), 'https://notes.example.invalid/.well-known/oauth-protected-resource/mcp');
  const challenge = unauthorized(config);
  assert.equal(challenge.status, 401);
  assert.match(challenge.headers['WWW-Authenticate'], /resource_metadata="https:\/\/notes\.example\.invalid\/\.well-known\/oauth-protected-resource\/mcp", scope="notes:documents:read"/);
});

test('verifier accepts only AuthCenter MCP tokens for this resource', async () => {
  const { pair, jwks } = await keyPair();
  const verify = createVerifier({ issuer, config: () => config, fetch: async () => Response.json(jwks) });
  const token = await verify('Bearer ' + await sign(pair, claims()));
  assert.equal(token.sub, 'user-1');
  assert.deepEqual(token.scopes, ['notes:documents:update']);
  for (const bad of [claims({ aud: 'https://other.example.invalid/mcp' }), claims({ token_use: undefined, scope: 'app:session' }), claims({ exp: 10 }), claims({ iss: 'https://evil.example.invalid' })]) {
    await assert.rejects(verify('Bearer ' + await sign(pair, bad)), (error) => error instanceof McpAuthError && error.status === 401);
  }
  await assert.rejects(verify('Bearer ' + await sign(pair, claims(), { alg: 'ES256', typ: 'JWT', kid: 'k1' })), McpAuthError);
  await assert.rejects(verify(null), (error) => error.status === 401 && /resource_metadata/.test(error.headers['WWW-Authenticate']));
});

test('tool authorization uses implies, refuses unapproved tools and issues step-up challenges with guidance', () => {
  const token = { sub: 'u', client_id: 'c', scopes: ['notes:documents:update'], gid: 'g', gv: 1, app_id: 'notes', acr: 'aal1', exp: 0, jti: 'j' };
  assert.equal(authorizeTool(config, token, 'search_notes').statusCheck, 'none');
  assert.deepEqual(visibleTools(config, token.scopes).map(t => t.name), ['search_notes']);
  assert.throws(() => authorizeTool(config, token, 'unknown_tool'), (e) => e.code === 'tool_not_approved');
  const guidance = reauthorizationGuidance({ permission: 'Delete your notes', reason: 'lapsed_idle', endedAt: 1765584000, appName: 'Notes' });
  assert.throws(() => authorizeTool(config, token, 'delete_note', { endedScopes: { 'notes:documents:delete': guidance } }), (e) => e.status === 403
    && /insufficient_scope/.test(e.headers['WWW-Authenticate']) && /notes:documents:delete/.test(e.headers['WWW-Authenticate']) && /14 days/.test(e.message));
});

test('activity reporter sends one mark per grant and hour, and re-queues on failure', async () => {
  const sent = [];
  let ok = false;
  const reporter = new ActivityReporter({ endpoint: issuer, appId: 'notes', serviceCredential: 'svc', now: () => 7200 + 10,
    fetch: async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response(null, { status: ok ? 200 : 503 }); } });
  assert.equal(reporter.record('g-1'), true);
  assert.equal(reporter.record('g-1'), false);
  assert.equal(await reporter.flush(), 0);
  ok = true;
  assert.equal(await reporter.flush(), 1);
  assert.equal(sent[1].url, issuer + '/v2/auth/mcp-activity');
  assert.deepEqual(sent[1].body.marks, [{ gid: 'g-1', hour: 7200, source: 'tool' }]);
});

test('revocation events verify with the service credential hash; denylist expires entries', async () => {
  const credential = 'svc-credential-0123456789abcdefghij';
  const keyText = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential))).toString('base64url');
  const body = JSON.stringify({ event_id: 'e1', event: 'grant_revoked', grant_id: 'g-1', grant_version: 2, not_after: 2000, occurred_at: 1000 });
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(keyText), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = 'sha256=' + Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))).toString('base64url');
  const event = await verifyRevocationEvent(credential, body, sig);
  assert.equal(event.grant_id, 'g-1');
  assert.equal(await verifyRevocationEvent('other-credential-000000000000000', body, sig), null);
  const deny = new Denylist(); deny.add('g-1', 2000);
  assert.equal(deny.has('g-1', 1500), true);
  assert.equal(deny.has('g-1', 2500), false);
});

test('status checker caches for 30 seconds in cached mode and always calls in sync mode', async () => {
  let calls = 0; let clock = 1000;
  const checker = new StatusChecker({ issuer, appId: 'notes', serviceCredential: 'svc', now: () => clock,
    fetch: async (url, init) => { calls++; assert.match(init.headers.authorization, /^Basic /); return Response.json({ active: true }); } });
  await checker.check('t', 'g', 'cached'); await checker.check('t', 'g', 'cached');
  assert.equal(calls, 1);
  clock += 31; await checker.check('t', 'g', 'cached');
  assert.equal(calls, 2);
  await checker.check('t', 'g', 'sync');
  assert.equal(calls, 3);
});

test('standard Billing tools exchange the MCP token and call the App-scoped read endpoint', async () => {
  const seen = [];
  const tools = billingTools({ appId: 'notes', issuer, billingOrigin: 'https://billing.example.invalid', serviceCredential: 'svc',
    fetch: async (url, init) => {
      seen.push(String(url));
      if (String(url).endsWith('/oauth/token')) { assert.equal(new URLSearchParams(init.body).get('scope'), 'billing:read'); return Response.json({ access_token: 'delegated', expires_in: 300, scope: 'app:delegated billing:read' }); }
      assert.equal(init.headers.authorization, 'Bearer delegated');
      return Response.json({ ai: null });
    } });
  assert.ok(tools.definitions.every(t => t.annotations.readOnlyHint === true));
  const out = await tools.call('billing_allowance', 'mcp-token');
  assert.deepEqual(out.data, { ai: null });
  assert.equal(seen[1], 'https://billing.example.invalid/v1/apps/notes/me/allowance');
});

test('activity reporter sends per-day call and refusal counts as increments, and keeps them on failure', async () => {
  const sent = [];
  let ok = false;
  const reporter = new ActivityReporter({ endpoint: issuer, appId: 'notes', serviceCredential: 'svc', now: () => 86400 + 10,
    fetch: async (url, init) => { sent.push(JSON.parse(init.body)); return new Response(null, { status: ok ? 200 : 503 }); } });
  reporter.count('g-1', 'call');
  reporter.count('g-1', 'call');
  reporter.count('g-1', 'denied');
  assert.equal(await reporter.flush(), 0);
  reporter.count('g-1', 'call');
  ok = true;
  assert.equal(await reporter.flush(), 1);
  assert.equal(sent[1].daily_mode, 'increment');
  assert.deepEqual(sent[1].daily, [{ gid: 'g-1', day: '1970-01-02', tool_calls: 3, denied_calls: 1 }]);
  assert.equal(await reporter.flush(), 0);
});

test('denylist refuses tokens up to the revoked grant version, not a reactivated grant', () => {
  const deny = new Denylist();
  deny.add('g-2', 2000, 5);
  assert.equal(deny.has('g-2', 1000, 4), true);
  assert.equal(deny.has('g-2', 1000, 5), true);
  assert.equal(deny.has('g-2', 1000, 6), false);
  assert.equal(deny.has('g-2', 1000), true);
  deny.add('g-3', 2000);
  assert.equal(deny.has('g-3', 1000, 99), true);
  assert.equal(deny.has('g-2', 2000, 4), false);
});

test('identity tools read current values through introspection; profile and email are independent', async () => {
  const { identityTools, buildManifest } = await import('../packages/mcp-auth/dist/index.js');
  let body = { active: true, profile: { account_id: 'acct-1', username: 'sample', name: 'Sample', avatar_url: null } };
  const calls = [];
  const ident = identityTools({ appId: 'notes', issuer, serviceCredential: 'svc', fetch: async (url, init) => { calls.push(String(url)); return Response.json(body); } });
  assert.deepEqual(ident.definitions.map(d => [d.name, d.required_scopes.all[0]]), [['get_profile', 'notes:profile:read'], ['get_email', 'notes:email:read']]);
  assert.deepEqual(await ident.call('get_profile', 'tok'), { account_id: 'acct-1', username: 'sample', name: 'Sample', avatar_url: null });
  await assert.rejects(ident.call('get_email', 'tok'), /permission_removed/);
  body = { active: true, email: 'sample@example.invalid', email_verified: true };
  assert.deepEqual(await ident.call('get_email', 'tok'), { email: 'sample@example.invalid', email_verified: true });
  await assert.rejects(ident.call('get_profile', 'tok'), /permission_removed/);
  body = { active: false };
  await assert.rejects(ident.call('get_profile', 'tok'), /access_removed/);
  assert.ok(calls.every(u => u === issuer + '/oauth/introspect'));
  assert.equal(calls.length, 5);
  const m = buildManifest({ appId: 'notes', resource: 'https://notes.example.invalid/mcp', scopes: [], tools: [], identityTools: ['profile'] });
  assert.deepEqual(m.identity_tools, ['profile']);
  assert.equal('identity_tools' in buildManifest({ appId: 'notes', resource: 'https://notes.example.invalid/mcp', scopes: [], tools: [] }), false);
});
