import { receiveStripeWebhook } from './stripe/webhook.mjs';
import { rejectIngress, resolveIngress } from './ingress.mjs';
import { readCatalog } from './catalog.mjs';
const publicAsset = /^\/(?:dev|user)\/docs(?:\/(?:index\.html|[a-z-]+\.html))?$/;
const appAsset = /^\/app\/(?:assets\/[\w.-]+\.(?:js|css)|theme-init\.js|favicon\.svg)$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ingress = await resolveIngress(request, env);
    if (!ingress) return rejectIngress();
    if (url.pathname === '/v1/webhooks/stripe' && request.method === 'POST') {
      if (ingress.kind === 'china') return rejectIngress();
      return receiveStripeWebhook(request, env);
    }
    if (url.pathname === '/healthz' && request.method === 'GET') {
      return health(env);
    }
    if (url.pathname === '/v1/catalog' && request.method === 'GET') {
      return readCatalog(env);
    }
    const readOnly = request.method === 'GET' || request.method === 'HEAD';
    const path = url.pathname.replace(/\/$/, '');
    const appPage = path === '' || path === '/app' || path === '/app/index.html';
    const appRequest = appPage || appAsset.test(path);
    const docsRequest = publicAsset.test(path) || path === '/docs.css';
    if ((!appRequest && !docsRequest) || !readOnly) {
      return new Response('Not found', {status:404});
    }
    url.pathname = appPage ? '/app/index.html' : path.endsWith('/docs') ? path + '/index.html' : path;
    const response = await env.ASSETS.fetch(new Request(url, {method:request.method}));
    const headers = new Headers(response.headers);
    headers.set('x-content-type-options', 'nosniff');
    headers.set('referrer-policy', 'no-referrer');
    headers.set('content-security-policy', appRequest
      ? "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
      : "default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'");
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status, statusText: response.statusText, headers
    });
  }
};
async function health(env) {
  const headers = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };
  try {
    const [schema, , auth] = await Promise.all([
      env.DB.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'app_entitlements'").first(),
      env.BILLING_ASSETS.head('health/binding-proof'),
      env.AUTH_SERVICE?.fetch('https://accounts.aryuki.com/healthz')
    ]);
    const authReady = auth ? auth.ok : null;
    const ready = Boolean(schema) && authReady !== false;
    return Response.json({ ready, service: 'aryuki-billing-worker', mode: env.RELEASE_MODE ?? 'local', authReady }, { status: ready ? 200 : 503, headers });
  } catch {
    return Response.json({ ready: false, service: 'aryuki-billing-worker' }, { status: 503, headers });
  }
}
