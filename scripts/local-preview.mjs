// Local UI preview: runs the real Billing Worker handler on http://localhost with an isolated in-memory D1
// (all migrations), a real UserQuota durable object backed by node:sqlite, the built public/ assets, and a
// synthetic AuthCenter that signs in a chosen fixture subject. Nothing here talks to production services.
//
//   npm run build:ui && node scripts/local-preview.mjs [port]
//   open http://localhost:8787/preview/login?as=admin   (or ?as=preview-user)
import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.mjs';
import { UserQuota } from '../src/quota/user-quota.mjs';
import { projectQuota } from '../src/quota/project.mjs';

const port = Number(process.argv[2] || 8787);
const origin = `http://localhost:${port}`;
const publicDir = new URL('../public/', import.meta.url);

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
      try { const out = list.map(item => ({ meta: sqlite.prepare(item.sql).run(...item.args) })); sqlite.exec('COMMIT'); return out; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
}

const objects = new Map();
const quotaNamespace = {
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

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webp': 'image/webp' };
const assets = {
  async fetch(request) {
    const path = normalize(decodeURIComponent(new URL(request.url).pathname)).replace(/^[\\/]+/, '');
    const file = join(publicDir.pathname.replace(/^\/([A-Za-z]:)/, '$1'), path);
    if (path.includes('..') || !existsSync(file)) return new Response('Not found', { status: 404 });
    return new Response(readFileSync(file), { headers: { 'content-type': types[extname(file)] ?? 'application/octet-stream' } });
  },
};

const sqlite = new DatabaseSync(':memory:');
const dir = new URL('../migrations/', import.meta.url);
for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(file, dir), 'utf8'));

const sessions = new Map();
let counter = 0;
let pendingSubject = 'preview-user';
const env = {
  RELEASE_MODE: 'local', AUTH_BROWSER_ORIGIN: 'https://accounts.preview.invalid', AUTH_SERVER_ORIGIN: 'https://accounts.preview.invalid',
  BILLING_BFF_KEY: 'local-preview-only-billing-bff-sealing-key', BILLING_AUTH_SERVICE_TOKEN: 'local-preview-only-service-token',
  SIGNUP_GIFTS_ENABLED: 'true', SIGNUP_GIFT_SERVICE_TOKEN: 'local-preview-only-signup-gift-token-000000',
  DB: d1(sqlite), USER_QUOTA: quotaNamespace, ASSETS: assets,
  AUTH_SERVICE: { async fetch(request) {
    const path = new URL(request.url).pathname;
    const body = await request.json().catch(() => ({}));
    if (path.endsWith('/token')) {
      const token = 'preview-access-' + (++counter);
      sessions.set(token, pendingSubject);
      return Response.json({ access_token: token, refresh_token: 'preview-refresh-' + counter, expires_in: 900, token_type: 'Bearer', sid: 'preview-grant-' + counter });
    }
    if (path.endsWith('/revoke')) return new Response(null, { status: 204 });
    if (path.endsWith('/billing-profile')) {
      const sub = sessions.get(request.headers.get('authorization')?.slice(7));
      return sub ? Response.json({ sub, username: sub, display_name: sub === 'admin' ? 'Admin' : 'Preview User', avatar: false }) : Response.json({}, { status: 401 });
    }
    const sub = sessions.get(request.headers.get('authorization')?.slice(7));
    if (!sub || body.client_id !== 'billing') return Response.json({ code: 'invalid_token' }, { status: 401 });
    return Response.json({ active: true, sub, client_id: 'billing', sid: 'preview-grant',
      ...(sub === 'admin' ? { identity_type: 'admin', authenticated_at: Math.floor(Date.now() / 1000) } : {}) });
  } },
};

// Synthetic seed data (fixture names only).
const now = Math.floor(Date.now() / 1000);
sqlite.exec(`INSERT INTO registered_apps (app_id,registry_version,access_model,status) VALUES
  ('notes',1,'lifetime','active'),('render',1,'lifetime','active'),('billing',1,'free','active'),('open',1,'free','active')`);
sqlite.exec("INSERT INTO billing_platform_owner (user_uuid) VALUES ('admin')");
sqlite.prepare(`INSERT INTO signup_gift_campaigns (campaign_id,version,capacity,enabled,benefits_json,label,updated_at,updated_by)
  VALUES ('launch-preview',1,50,1,'{"lifetime_app_ids":["notes"]}','Launch preview',?, 'admin')`).run(now);
sqlite.prepare(`INSERT INTO resource_meters (app_id,meter_code,version,display_name,unit,meter_kind,included_quantity,reservation_ttl_seconds,state,updated_by,updated_at)
  VALUES ('notes','exports',1,'PDF exports','export','consumable',20,900,'active','admin',?)`).run(now);

async function seed() {
  const call = (path, init) => worker.fetch(new Request(origin + path, init), env);
  // Sign in the fixture admin through the real BFF flow to issue the seed gift.
  pendingSubject = 'admin';
  const start = await call('/auth/login?return_to=%2Fdash');
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const done = await call('/auth/callback?' + new URLSearchParams({ code: 'preview-code-0123456789', state }), { headers: { cookie: start.headers.get('set-cookie').split(';')[0] } });
  const cookie = done.headers.getSetCookie().find(line => line.startsWith('__Host-billing_session=')).split(';')[0];
  const admin = (path, body) => call(path, { method: 'POST', body: JSON.stringify(body), headers: { cookie, origin, 'content-type': 'application/json' } });
  const quota = quotaNamespace.get('preview-user');
  const send = (route, body) => quota.fetch(new Request('https://quota.internal/' + route, { method: 'POST', body: JSON.stringify(body) }));
  await send('plan', { version: 1, session: 1000, weekly: 10000 });
  await send('admit', { id: 'preview-job-1', units: 420 });
  await send('settle', { id: 'preview-job-1', actual: 420 });
  await admin('/v1/admin/gifts', { user_uuid: 'preview-user', command_key: 'preview-gift-0001', reason: 'Preview seed',
    components: [{ kind: 'lifetime_apps', app_ids: ['render'] }, { kind: 'credits', units: 300, expires_at: null }, { kind: 'reset_cards', reset_kind: 'session', count: 2, expires_at: null }] });
  await projectQuota(env, 'preview-user');
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    if (url.pathname === '/preview/login') {
      // Synthetic AuthCenter: start the real BFF login, approve immediately, return to the real callback.
      pendingSubject = url.searchParams.get('as') === 'admin' ? 'admin' : 'preview-user';
      const start = await worker.fetch(new Request(origin + '/auth/login?return_to=' + encodeURIComponent(pendingSubject === 'admin' ? '/dash' : '/user/preview-user')), env);
      const state = new URL(start.headers.get('location')).searchParams.get('state');
      res.writeHead(302, { location: `/auth/callback?code=preview-code-${Date.now()}&state=${encodeURIComponent(state)}`, 'set-cookie': start.headers.getSetCookie() });
      return res.end();
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(url, { method: req.method, headers: Object.entries(req.headers).filter(([, v]) => typeof v === 'string'),
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
    const response = await worker.fetch(request, env, { waitUntil() {}, passThroughOnException() {} });
    const headers = {};
    response.headers.forEach((value, key) => { if (key !== 'set-cookie') headers[key] = value; });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) headers['set-cookie'] = cookies;
    res.writeHead(response.status, headers);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Preview error: ' + (error?.message ?? error));
  }
}).listen(port, async () => {
  await seed();
  console.log(`Billing local preview on ${origin} (synthetic data). Sign in: ${origin}/preview/login?as=admin`);
});
