// MCP sample App: an independent V2 SubApp Worker that demonstrates the complete V2 + MCP integration.
// - V2 sign-in for the browser UI (Authorization Code + PKCE through @aryuki-dev/auth-sdk)
// - an MCP protected resource at /mcp (@aryuki-dev/mcp-auth): verification, scopes, status checks, activity
// - read-only Billing tools through delegated tokens, and a custom permission action (publish)
// All data is synthetic and isolated in this Worker's own D1 database. See README.md.
import { AuthClient } from '@aryuki-dev/auth-sdk';
import { BillingClient } from '@aryuki-dev/billing-sdk';
import { HttpTransport } from '@aryuki-dev/shared-types';
import {
  billingTools, createMcpServer, Denylist, exchangeForDelegatedToken, identityTools, protectedResourceMetadata, resourceConfigLoader, StatusChecker,
  submitManifest, verifyRevocationEvent,
} from '@aryuki-dev/mcp-auth';
import { manifest } from './manifest.mjs';

const enc = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (v) => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(v))));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

function origin(env, request) { return env.PUBLIC_ORIGIN || new URL(request.url).origin; }
const resourceOf = (env, request) => origin(env, request) + '/mcp';

// ---------------------------------------------------------------------------------------------------------------------
// Signed cookies (HMAC) for the PKCE state and the browser session id.

async function hmac(env, value) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(value))));
}
async function sealCookie(env, name, value, maxAge) {
  const body = b64url(enc.encode(JSON.stringify(value)));
  return `${name}=${body}.${await hmac(env, name + body)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
async function openCookie(env, request, name) {
  const raw = (request.headers.get('cookie') || '').split(/;\s*/).find(p => p.startsWith(name + '='))?.slice(name.length + 1);
  if (!raw) return null;
  const [body, sig] = raw.split('.');
  if (!body || !sig || sig !== await hmac(env, name + body)) return null;
  try { return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)))); } catch { return null; }
}

// ---------------------------------------------------------------------------------------------------------------------
// V2 browser session (BFF): tokens stay in D1; the browser holds only a signed session id.

const auth = (env) => new AuthClient(new HttpTransport(env.AUTH_ISSUER), env.APP_ID);
const billing = (env) => new BillingClient(new HttpTransport(env.BILLING_ORIGIN));

async function browserSession(env, request) {
  const cookie = await openCookie(env, request, '__Host-sample_session');
  if (!cookie?.id) return null;
  const row = await env.DB.prepare('SELECT * FROM sessions WHERE id_hash=? AND expires_at>?').bind(await sha(cookie.id), now()).first();
  if (!row) return null;
  if (row.access_expires_at - 60 <= now()) {
    try {
      const fresh = await auth(env).refresh(row.refresh_token, 'refresh-' + random(12), { serviceToken: env.SERVICE_CREDENTIAL });
      await env.DB.prepare('UPDATE sessions SET access_token=?, refresh_token=?, access_expires_at=? WHERE id_hash=?')
        .bind(fresh.access_token, fresh.refresh_token, now() + fresh.expires_in, row.id_hash).run();
      row.access_token = fresh.access_token;
    } catch { await env.DB.prepare('DELETE FROM sessions WHERE id_hash=?').bind(row.id_hash).run(); return null; }
  }
  return row;
}

function claims(token) {
  try { return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)))); } catch { return {}; }
}

// ---------------------------------------------------------------------------------------------------------------------
// MCP resource.

let cache = null;
function mcp(env, request) {
  if (cache) return cache;
  const issuer = env.AUTH_ISSUER;
  const config = resourceConfigLoader({ issuer, appId: env.APP_ID, serviceCredential: env.SERVICE_CREDENTIAL, resource: resourceOf(env, request), ttlSeconds: 30 });
  const status = new StatusChecker({ issuer, appId: env.APP_ID, serviceCredential: env.SERVICE_CREDENTIAL });
  const denylist = new Denylist();
  const bill = billingTools({ appId: env.APP_ID, issuer, billingOrigin: env.BILLING_ORIGIN, serviceCredential: env.SERVICE_CREDENTIAL });
  // Profile and email come from AuthCenter on every call; the sample stores neither.
  const ident = identityTools({ appId: env.APP_ID, issuer, serviceCredential: env.SERVICE_CREDENTIAL });
  const log = (ctx, tool, ok) => ctx.waitUntil(env.DB.prepare('INSERT INTO tool_log (owner_sub, client_id, tool, ok, at) VALUES (?,?,?,?,?)').bind(ctx.token.sub, ctx.token.client_id, tool, ok ? 1 : 0, now()).run());
  const item = async (ctx, id) => {
    const row = await env.DB.prepare('SELECT * FROM items WHERE id=? AND owner_sub=?').bind(String(id || ''), ctx.token.sub).first();
    if (!row) throw new Error('Item not found for this account.');
    return row;
  };
  const view = (r, base) => ({ id: r.id, title: r.title, body: r.body, status: r.status, published: r.published === 1, public_url: r.published ? `${base}/p/${r.id}` : null,
    created_by: r.created_by, created_at: new Date(r.created_at * 1000).toISOString(), updated_at: new Date(r.updated_at * 1000).toISOString() });
  const base = origin(env, request);
  const tools = [
    { name: 'whoami', description: 'Shows the authorized account (an opaque ID), the connected client and the authorization assurance level.', inputSchema: { type: 'object', properties: {} },
      handler: async (_a, ctx) => { log(ctx, 'whoami', true); return { account_id: ctx.token.sub, client_id: ctx.token.client_id,
        assurance: ctx.token.acr, access_token_expires_at: new Date(ctx.token.exp * 1000).toISOString() }; } },
    { name: 'list_permissions', description: 'Lists the permissions granted to this AI app for Sample Notes, with their state and end date.', inputSchema: { type: 'object', properties: {} },
      handler: async (_a, ctx) => { const info = await status.introspect(ctx.rawToken); log(ctx, 'list_permissions', true);
        return { granted: ctx.token.scopes, states: Object.entries(info.scope_states || {}).map(([scope, s]) => ({ scope, title: s.title, state: s.state, ends_at: s.ends_at ? new Date(s.ends_at * 1000).toISOString() : null })) }; } },
    { name: 'search_items', description: 'Searches your test items by text and status.', inputSchema: { type: 'object', properties: { query: { type: 'string' }, status: { type: 'string', enum: ['open', 'done', 'archived'] }, limit: { type: 'integer', minimum: 1, maximum: 50 } } },
      handler: async (a, ctx) => {
        const q = '%' + String(a.query || '').replace(/[%_]/g, '') + '%';
        const { results } = await env.DB.prepare(`SELECT * FROM items WHERE owner_sub=? AND (title LIKE ? OR body LIKE ?) AND (? IS NULL OR status=?) ORDER BY updated_at DESC LIMIT ?`)
          .bind(ctx.token.sub, q, q, a.status ?? null, a.status ?? null, Math.min(50, Number(a.limit) || 20)).all();
        log(ctx, 'search_items', true); return { items: results.map(r => view(r, base)) };
      } },
    { name: 'get_item', description: 'Reads one test item.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      handler: async (a, ctx) => { const r = await item(ctx, a.id); log(ctx, 'get_item', true); return view(r, base); } },
    { name: 'create_item', description: 'Creates a test item. Counts one unit on the App meter when the meter is configured.', inputSchema: { type: 'object', properties: { title: { type: 'string', minLength: 1, maxLength: 120 }, body: { type: 'string', maxLength: 2000 } }, required: ['title'] },
      handler: async (a, ctx) => {
        const title = String(a.title || '').trim().slice(0, 120); if (!title) throw new Error('A title is required.');
        const id = crypto.randomUUID(); const t = now();
        await env.DB.prepare('INSERT INTO items (id, owner_sub, title, body, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').bind(id, ctx.token.sub, title, String(a.body || '').slice(0, 2000), ctx.token.client_id, t, t).run();
        const meter = await recordMeter(env, ctx, id).catch(e => ({ recorded: false, reason: String(e.message || e) }));
        log(ctx, 'create_item', true);
        return { ...view(await item(ctx, id), base), meter };
      } },
    { name: 'update_item', description: 'Changes the title, text or status of a test item.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string', maxLength: 120 }, body: { type: 'string', maxLength: 2000 }, status: { type: 'string', enum: ['open', 'done', 'archived'] } }, required: ['id'] },
      handler: async (a, ctx) => {
        const r = await item(ctx, a.id);
        await env.DB.prepare('UPDATE items SET title=?, body=?, status=?, updated_at=? WHERE id=? AND owner_sub=?')
          .bind(a.title ? String(a.title).slice(0, 120) : r.title, a.body !== undefined ? String(a.body).slice(0, 2000) : r.body, a.status || r.status, now(), r.id, ctx.token.sub).run();
        log(ctx, 'update_item', true); return view(await item(ctx, r.id), base);
      } },
    { name: 'delete_item', description: 'Permanently deletes a test item.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      handler: async (a, ctx) => { const r = await item(ctx, a.id); await env.DB.prepare('DELETE FROM items WHERE id=? AND owner_sub=?').bind(r.id, ctx.token.sub).run(); log(ctx, 'delete_item', true); return { deleted: r.id }; } },
    { name: 'publish_item', description: 'Publishes a test item at a public link (custom permission action "publish").', inputSchema: { type: 'object', properties: { id: { type: 'string' }, published: { type: 'boolean' } }, required: ['id'] },
      handler: async (a, ctx) => { const r = await item(ctx, a.id); await env.DB.prepare('UPDATE items SET published=?, updated_at=? WHERE id=?').bind(a.published === false ? 0 : 1, now(), r.id).run(); log(ctx, 'publish_item', true); return view(await item(ctx, r.id), base); } },
    ...ident.definitions.map(def => ({ name: def.name, description: ({
      get_profile: 'Your account ID, username, full name and profile picture URL (needs the "View your profile" permission).',
      get_email: 'Your current email address and whether it is verified (needs the "View your email address" permission).' })[def.name],
      inputSchema: { type: 'object', properties: {} },
      handler: async (_a, ctx) => { const out = await ident.call(def.name, ctx.rawToken); log(ctx, def.name, true); return out; } })),
    ...bill.definitions.map(def => ({ name: def.name, description: ({
      billing_status: 'Your access to Sample Notes and subscription status (no prices).', billing_allowance: 'AI usage windows as percentages with reset times, and AI Credits.',
      billing_meters: 'Usage meters of Sample Notes with limits and remaining amounts.', billing_storage: 'Storage used by Sample Notes and your account capacity and remaining space.',
      billing_usage_history: 'Usage history of Sample Notes (AI as request counts).' })[def.name],
      inputSchema: def.name === 'billing_usage_history' ? { type: 'object', properties: { kind: { type: 'string', enum: ['ai', 'meter', 'storage'] } } } : { type: 'object', properties: {} },
      handler: async (a, ctx) => { const out = await bill.call(def.name, ctx.rawToken, a); log(ctx, def.name, true); return out; } })),
  ];
  const server = createMcpServer({ name: 'Sample Notes', version: '1.0.0', issuer, appId: env.APP_ID, serviceCredential: env.SERVICE_CREDENTIAL, config, tools, denylist,
    instructions: 'Sample Notes is a test App with synthetic data. Use it to verify AI agent authorization, permissions and read-only Billing information.' });
  cache = { server, config, denylist, loadedAt: 0 };
  return cache;
}

/** Counts one unit on the App's custom meter with a delegated token (meter:report); skipped when no meter is configured. */
async function recordMeter(env, ctx, id) {
  if (!env.METER_CODE) return { recorded: false, reason: 'no meter configured' };
  const delegated = await exchangeForDelegatedToken({ issuer: env.AUTH_ISSUER, appId: env.APP_ID, serviceCredential: env.SERVICE_CREDENTIAL, subjectToken: ctx.rawToken, capabilities: ['meter:report'] });
  const op = 'item-' + id.slice(0, 32);
  const options = { accessToken: delegated.accessToken, serviceToken: env.SERVICE_CREDENTIAL, idempotencyKey: op };
  await billing(env).reserveMeter({ app_id: env.APP_ID, meter_code: env.METER_CODE, operation_id: op, quantity: 1, business_object: id }, options);
  await billing(env).commitMeter({ app_id: env.APP_ID, meter_code: env.METER_CODE, operation_id: op, actual_quantity: 1 }, options);
  return { recorded: true, meter_code: env.METER_CODE };
}

async function refreshDenylist(env, state) {
  if (now() - state.loadedAt < 10) return;
  const { results } = await env.DB.prepare('SELECT grant_id, not_after, grant_version FROM revoked_grants WHERE not_after>?').bind(now()).all();
  for (const r of results) state.denylist.add(r.grant_id, r.not_after, r.grant_version ?? undefined);
  state.loadedAt = now();
}

// ---------------------------------------------------------------------------------------------------------------------
// Browser UI.

const layout = (title, body) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Sample Notes</title><meta name="robots" content="noindex"><style>
:root{color-scheme:light dark;--bg:#f6f8fb;--card:#fff;--line:#e3e7ee;--muted:#5b6472;--accent:#4f46e5}
@media (prefers-color-scheme:dark){:root{--bg:#11141a;--card:#1a1e26;--line:#2b313c;--muted:#a3abb8}}
body{font:15px/1.5 system-ui,sans-serif;background:var(--bg);margin:0}main{max-width:960px;margin:0 auto;padding:24px 16px;display:grid;gap:16px}
section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px}h1{margin:0;font-size:1.4rem}h2{margin:0 0 10px;font-size:1.05rem}
.muted{color:var(--muted)}code{font-size:.85em;word-break:break-all}table{width:100%;border-collapse:collapse;font-size:.9rem}td,th{text-align:left;padding:6px;border-bottom:1px solid var(--line);vertical-align:top}
button,.btn{background:var(--accent);color:#fff;border:0;border-radius:9px;padding:8px 14px;font:inherit;cursor:pointer;text-decoration:none;display:inline-block}
.secondary{background:transparent;color:inherit;border:1px solid var(--line)}input,textarea,select{font:inherit;padding:8px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit}
form.inline{display:inline}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px}pre{white-space:pre-wrap;font-size:.8rem;margin:0}
header{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}</style></head><body><main>${body}</main></body></html>`,
{ headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'self' https:; base-uri 'none'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff' } });

const safe = async (fn) => { try { return await fn(); } catch (e) { return { error: String(e?.code || e?.message || e) }; } };

async function home(env, request) {
  const base = origin(env, request);
  const intro = `<header><div><h1>Sample Notes</h1><p class="muted">A reference V2 SubApp with an MCP server. All data is synthetic test data.</p></div>
    <nav><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></nav></header>
    <section><h2>Connect an AI app</h2><p>MCP endpoint: <code>${esc(base)}/mcp</code></p>
    <p class="muted">Add this URL to your AI app (for example Codex: <code>codex mcp add sample-notes --url ${esc(base)}/mcp</code>). It opens Aryuki Account to sign in and approve permissions; no token needs to be copied.</p></section>`;
  const session = await browserSession(env, request);
  if (!session) return layout('Home', intro + `<section><h2>Inspect your test data</h2><p>Sign in to see your items, permissions and Billing information as the AI app sees them.</p><a class="btn" href="/auth/login">Sign in with Aryuki Account</a></section>`);
  const c = claims(session.access_token);
  const opts = { accessToken: session.access_token, serviceToken: env.SERVICE_CREDENTIAL };
  const [{ results: items }, { results: logs }, status, allowance, meters, storage, history, connections] = await Promise.all([
    env.DB.prepare('SELECT * FROM items WHERE owner_sub=? ORDER BY updated_at DESC LIMIT 100').bind(session.sub).all(),
    env.DB.prepare('SELECT * FROM tool_log WHERE owner_sub=? ORDER BY at DESC LIMIT 20').bind(session.sub).all(),
    safe(() => billing(env).appBillingStatus(env.APP_ID, opts)), safe(() => billing(env).appAllowance(env.APP_ID, opts)), safe(() => billing(env).appMeters(env.APP_ID, opts)),
    safe(() => billing(env).appStorage(env.APP_ID, opts)), safe(() => billing(env).appUsageHistory(env.APP_ID, { kind: 'ai' }, opts)),
    safe(async () => (await fetch(env.AUTH_ISSUER + '/v2/auth/mcp-connections', { method: 'POST', headers: { 'content-type': 'application/json',
      'x-aryuki-service-authorization': 'Bearer ' + env.SERVICE_CREDENTIAL, authorization: 'Bearer ' + session.access_token }, body: JSON.stringify({ client_id: env.APP_ID }) })).json()),
  ]);
  const agents = (connections.items || []).map(a => `<tr><td>${a.client.icon_url ? `<img src="${esc(a.client.icon_url)}" alt="" width="20" height="20"> ` : ''}${esc(a.client.name)}</td>
    <td>${esc(a.client.tier)}</td><td>${esc(a.status)}</td><td>${esc((a.scopes || []).filter(s => s.state === 'active').map(s => s.scope).join(', '))}</td><td>${new Date(a.last_used_at * 1000).toISOString().slice(0, 16)}</td></tr>`).join('');
  return layout('Home', intro + `
    <section><header><h2>Signed in</h2><form class="inline" method="post" action="/auth/logout"><button class="secondary">Sign out</button></form></header>
      <div class="grid"><div><strong>${esc(c.name || c.username)}</strong><div class="muted">@${esc(c.username)}</div></div><div>Account ID<div class="muted"><code>${esc(c.sub)}</code></div></div>
      <div>Assurance<div class="muted">${esc(c.acr)}</div></div><div>Session token expires<div class="muted">${new Date(c.exp * 1000).toISOString().slice(11, 19)} UTC</div></div></div></section>
    <section><h2>Your test items</h2><form method="post" action="/items" class="grid"><input name="title" placeholder="New item title" required maxlength="120"><input name="body" placeholder="Text (optional)" maxlength="2000"><button>Add item</button></form>
      <table><tr><th>Title</th><th>Status</th><th>Public</th><th>Created by</th><th>Updated</th><th></th></tr>${items.map(r => `<tr><td>${esc(r.title)}<div class="muted">${esc(r.body)}</div></td><td>${esc(r.status)}</td>
      <td>${r.published ? `<a href="/p/${esc(r.id)}">link</a>` : '—'}</td><td><code>${esc(r.created_by)}</code></td><td>${new Date(r.updated_at * 1000).toISOString().slice(0, 16)}</td>
      <td><form class="inline" method="post" action="/items/${esc(r.id)}/delete"><button class="secondary">Delete</button></form></td></tr>`).join('') || '<tr><td colspan="6" class="muted">No items yet.</td></tr>'}</table></section>
    <section><h2>Connected AI agents</h2><table><tr><th>Agent</th><th>Verification</th><th>Status</th><th>Permissions</th><th>Last used (UTC)</th></tr>${agents || '<tr><td colspan="5" class="muted">No agents connected.</td></tr>'}</table>
      <p class="muted">Manage them in your Aryuki account under Connected agents.</p></section>
    <section><h2>Recent agent activity</h2><table><tr><th>Time (UTC)</th><th>Tool</th><th>Client</th></tr>${logs.map(l => `<tr><td>${new Date(l.at * 1000).toISOString().slice(0, 19)}</td><td>${esc(l.tool)}</td><td><code>${esc(l.client_id)}</code></td></tr>`).join('') || '<tr><td colspan="3" class="muted">No activity yet.</td></tr>'}</table></section>
    <section><h2>Billing (read-only, as the agent's Billing tools see it)</h2><div class="grid">
      <div><strong>Status</strong><pre>${esc(JSON.stringify(status, null, 2))}</pre></div><div><strong>AI allowance</strong><pre>${esc(JSON.stringify(allowance, null, 2))}</pre></div>
      <div><strong>Meters</strong><pre>${esc(JSON.stringify(meters, null, 2))}</pre></div><div><strong>Storage</strong><pre>${esc(JSON.stringify(storage, null, 2))}</pre></div>
      <div><strong>AI usage history</strong><pre>${esc(JSON.stringify(history, null, 2))}</pre></div></div></section>`);
}

const staticPage = (title, body) => layout(title, `<section><h1>${esc(title)}</h1>${body}<p><a href="/">Back</a></p></section>`);
const privacy = () => staticPage('Privacy policy', `<p class="muted">Updated 2026-12-13.</p>
<p>Sample Notes is a test and reference App operated by the Aryuki platform team. It stores only synthetic test items you or your AI agents create.</p>
<h2>Data</h2><ul><li>From Aryuki Account: your account ID, username, name and profile photo, used only to show who is signed in.</li><li>Items you create (title, text, status), stored in this App's own database.</li><li>A short log of which agent tool ran and when, kept for 30 days.</li></ul>
<h2>AI agents</h2><p>AI apps you connect act only with the permissions you approve in Aryuki Account. Tools return your test items and read-only Billing information for this App. You can remove an agent at any time under Connected agents in your Aryuki account.</p>
<h2>AI processing</h2><p>This App does not send your items to AI models and never uses them for training.</p>
<h2>Sharing and retention</h2><p>Data is hosted on the platform's cloud infrastructure and is not sold or shared. Delete items at any time; all test data may be reset without notice.</p>
<h2>Contact</h2><p>Use the support contact in your Aryuki account.</p>`);
const terms = () => staticPage('Terms of Service', '<p>Sample Notes is provided for testing only, without warranty. Do not store real personal or confidential information. Test data may be deleted at any time.</p>');

// ---------------------------------------------------------------------------------------------------------------------

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === '/healthz') return json({ ok: true });
  if (path === '/.well-known/oauth-protected-resource/mcp' || path === '/.well-known/oauth-protected-resource') {
    const state = mcp(env, request);
    return new Response(JSON.stringify(protectedResourceMetadata({ config: await state.config(), issuer: env.AUTH_ISSUER, name: 'Sample Notes', documentation: origin(env, request) + '/' })),
      { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } });
  }
  if (path === '/mcp') {
    const state = mcp(env, request);
    await refreshDenylist(env, state).catch(() => null);
    return state.server(request, p => ctx.waitUntil(p));
  }
  if (path === '/.well-known/mcp-auth/events' && request.method === 'POST') {
    const body = await request.text();
    const event = await verifyRevocationEvent(env.SERVICE_CREDENTIAL, body, request.headers.get('x-mcp-auth-signature'));
    if (!event) return json({ error: 'invalid_signature' }, 401);
    if (event.event !== 'grant_narrowed') {
      await env.DB.prepare('INSERT INTO revoked_grants (grant_id, not_after, grant_version) VALUES (?,?,?) ON CONFLICT(grant_id) DO UPDATE SET not_after=MAX(not_after, excluded.not_after), grant_version=MAX(COALESCE(grant_version, 0), excluded.grant_version)').bind(event.grant_id, event.not_after, event.grant_version).run();
      cache?.denylist.add(event.grant_id, event.not_after, event.grant_version);
    }
    return new Response(null, { status: 204 });
  }
  if (path === '/privacy') return privacy();
  if (path === '/terms') return terms();
  if (path.startsWith('/p/')) {
    const row = await env.DB.prepare('SELECT title, body, updated_at FROM items WHERE id=? AND published=1').bind(path.slice(3)).first();
    return row ? staticPage(row.title, `<p>${esc(row.body)}</p><p class="muted">Published test item</p>`) : new Response('Not found', { status: 404 });
  }
  if (path === '/auth/login') {
    const verifier = random(48); const state = random(24);
    const challenge = await sha(verifier);
    const redirectUri = origin(env, request) + '/auth/callback';
    const location = auth(env).authorizeUrl(env.AUTH_ISSUER, { redirectUri, state, challenge });
    return new Response(null, { status: 302, headers: { location, 'set-cookie': await sealCookie(env, '__Host-sample_pkce', { verifier, state }, 600) } });
  }
  if (path === '/auth/callback') {
    const pkce = await openCookie(env, request, '__Host-sample_pkce');
    if (!pkce || url.searchParams.get('state') !== pkce.state || !url.searchParams.get('code')) return staticPage('Sign-in failed', '<p>Start again.</p>');
    const tokens = await auth(env).exchange({ code: url.searchParams.get('code'), verifier: pkce.verifier, redirectUri: origin(env, request) + '/auth/callback' }, { serviceToken: env.SERVICE_CREDENTIAL });
    const id = random(32); const sub = claims(tokens.access_token).sub;
    await env.DB.prepare('INSERT INTO sessions (id_hash, sub, access_token, refresh_token, access_expires_at, created_at, expires_at) VALUES (?,?,?,?,?,?,?)')
      .bind(await sha(id), sub, tokens.access_token, tokens.refresh_token, now() + tokens.expires_in, now(), now() + 7 * 86400).run();
    const headers = new Headers({ location: '/' });
    headers.append('set-cookie', await sealCookie(env, '__Host-sample_session', { id }, 7 * 86400));
    headers.append('set-cookie', '__Host-sample_pkce=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
    return new Response(null, { status: 302, headers });
  }
  if (request.method === 'POST' && request.headers.get('origin') !== origin(env, request)) return json({ error: 'invalid_origin' }, 403);
  if (path === '/auth/logout' && request.method === 'POST') {
    const session = await browserSession(env, request);
    if (session) {
      await auth(env).revoke({ scope: 'app' }, { accessToken: session.access_token, serviceToken: env.SERVICE_CREDENTIAL }).catch(() => null);
      await env.DB.prepare('DELETE FROM sessions WHERE id_hash=?').bind(session.id_hash).run();
    }
    return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': '__Host-sample_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' } });
  }
  if (path === '/items' && request.method === 'POST') {
    const session = await browserSession(env, request);
    if (!session) return new Response(null, { status: 303, headers: { location: '/auth/login' } });
    const form = await request.formData(); const t = now();
    const title = String(form.get('title') || '').trim().slice(0, 120);
    if (title) await env.DB.prepare('INSERT INTO items (id, owner_sub, title, body, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').bind(crypto.randomUUID(), session.sub, title, String(form.get('body') || '').slice(0, 2000), 'browser', t, t).run();
    return new Response(null, { status: 303, headers: { location: '/' } });
  }
  const del = /^\/items\/([0-9a-f-]{36})\/delete$/.exec(path);
  if (del && request.method === 'POST') {
    const session = await browserSession(env, request);
    if (session) await env.DB.prepare('DELETE FROM items WHERE id=? AND owner_sub=?').bind(del[1], session.sub).run();
    return new Response(null, { status: 303, headers: { location: '/' } });
  }
  if (path === '/') return home(env, request);
  return new Response('Not found', { status: 404 });
}

export default {
  async fetch(request, env, ctx) {
    try { return await route(request, env, ctx); }
    catch (error) {
      // Before the App and its MCP resource are registered in AuthCenter, configuration lookups fail: say so clearly.
      if (String(error?.message) === 'app_config_unavailable') { cache = null; return json({ error: 'not_configured', detail: 'The App is not registered with Aryuki Account yet.' }, 503); }
      return json({ error: 'internal_error', detail: String(error?.code || error?.message || 'unexpected') }, 500);
    }
  },
  async scheduled(_event, env) {
    // Keep the approved manifest in step with the code (unchanged resubmissions are ignored by AuthCenter).
    if (env.PUBLIC_ORIGIN) {
      const result = await submitManifest({ issuer: env.AUTH_ISSUER, appId: env.APP_ID, serviceCredential: env.SERVICE_CREDENTIAL, manifest: manifest(env.APP_ID, env.PUBLIC_ORIGIN + '/mcp') })
        .catch(error => ({ status: 0, body: { code: String(error) } }));
      // Log only failures: the resource is not registered yet, the credential is wrong, or validation failed.
      if (result.status >= 300 || result.status === 0) console.warn('manifest_submission_failed', result.status, result.body?.code ?? '', JSON.stringify(result.body?.validation?.errors ?? []));
    }
    await env.DB.batch([
      env.DB.prepare('DELETE FROM revoked_grants WHERE not_after<=?').bind(now()),
      env.DB.prepare('DELETE FROM sessions WHERE expires_at<=?').bind(now()),
      env.DB.prepare('DELETE FROM tool_log WHERE at<=?').bind(now() - 30 * 86400),
    ]);
  },
};
