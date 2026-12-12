import assert from 'node:assert/strict';
import test from 'node:test';
import { ActivityReporter, authorizeTool, createVerifier, McpAuthError, metadataUrl, protectedResourceMetadata, reauthorizationGuidance, unauthorized, visibleTools } from '../packages/mcp-auth/dist/index.js';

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
