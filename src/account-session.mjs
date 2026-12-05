const encoder = new TextEncoder();
const decoder = new TextDecoder();
const browserCookie = '__Host-billing_login';
const sessionCookie = '__Host-billing_session';
const loginSeconds = 300;
const sessionSeconds = 30 * 86400;
const refreshEarly = 30;
const sessionEntropy = /^[A-Za-z0-9_-]{43}$/;
export const noStore = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };
const seconds = () => Math.floor(Date.now() / 1000);

function encode64(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decode64(value) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

const random = () => encode64(crypto.getRandomValues(new Uint8Array(32)));
const hashRaw = async value => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const hash = async value => encode64(await hashRaw(value));

async function cipherKey(env) {
  if (typeof env.BILLING_BFF_KEY !== 'string' || env.BILLING_BFF_KEY.length < 32) throw new Error('BFF credential sealing key unavailable');
  return crypto.subtle.importKey('raw', await hashRaw('aryuki-billing-web-session-v1:' + env.BILLING_BFF_KEY), { name: 'AES-GCM' }, false, ['encrypt','decrypt']);
}

async function seal(env, binding, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(binding) }, await cipherKey(env), encoder.encode(JSON.stringify(value)));
  return 'v1.' + encode64(iv) + '.' + encode64(new Uint8Array(bytes));
}

async function unseal(env, binding, value) {
  const [version, iv, ciphertext, extra] = value.split('.');
  if (version !== 'v1' || !iv || !ciphertext || extra) throw new Error('Invalid BFF credential');
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode64(iv), additionalData: encoder.encode(binding) }, await cipherKey(env), decode64(ciphertext));
  return JSON.parse(decoder.decode(bytes));
}

export function apiError(code, status) {
  return Response.json({ code }, { status, headers: noStore });
}

function cookie(request, name) {
  const value = (request.headers.get('cookie') ?? '').split(';').map(part => part.trim())
    .find(part => part.startsWith(name + '='))?.slice(name.length + 1);
  return sessionEntropy.test(value ?? '') ? value : null;
}

const cookieHeader = (name, value, maxAge) => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;

function redirect(location, cookies) {
  const headers = new Headers({ ...noStore, location });
  for (const item of cookies) headers.append('set-cookie', item);
  return new Response(null, { status: 302, headers });
}

function origin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value) throw new Error('Auth HTTPS origin must be configured');
  return url.origin;
}

function authOrigins(env, ingress) {
  return {
    browser: origin(ingress.kind === 'china' ? env.AUTH_CHINA_ORIGIN : env.AUTH_BROWSER_ORIGIN),
    server: origin(env.AUTH_SERVER_ORIGIN),
  };
}

function configured(env) {
  return env.RELEASE_MODE !== 'bootstrap' && env.DB && typeof env.BILLING_AUTH_SERVICE_TOKEN === 'string'
    && env.BILLING_AUTH_SERVICE_TOKEN.length >= 24 && typeof env.BILLING_BFF_KEY === 'string'
    && env.BILLING_BFF_KEY.length >= 32 && Boolean(env.AUTH_SERVICE || env.AUTH_HTTP_ENABLED === 'true');
}

async function authRequest(env, ingress, path, values, accessToken) {
  const { server } = authOrigins(env, ingress);
  const request = new Request(new URL('/v2/auth/' + path, server), {
    method: 'POST', headers: {
      'content-type': 'application/json',
      'x-aryuki-service-authorization': 'Bearer ' + env.BILLING_AUTH_SERVICE_TOKEN,
      ...(accessToken ? { authorization: 'Bearer ' + accessToken } : {}),
    },
    body: JSON.stringify({ client_id: 'billing', ...values }),
    redirect: 'manual', signal: AbortSignal.timeout(8_000),
  });
  return env.AUTH_SERVICE ? env.AUTH_SERVICE.fetch(request) : fetch(request);
}

function safeReturn(value, publicOrigin) {
  if (!value) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f]/u.test(value) || value.length > 512) return null;
  const url = new URL(value, publicOrigin);
  const known = ['/', '/app', '/app/', '/admin/catalog', '/admin/storage'].includes(url.pathname)
    || /^\/products\/[A-Za-z0-9_-]{1,128}$/u.test(url.pathname) || Boolean(workspacePath(url.pathname));
  if (url.origin !== publicOrigin || !known) return null;
  for (const param of ['code','state','token','session_id']) url.searchParams.delete(param);
  return url.pathname + url.search + url.hash;
}

const userAreas = ['usage','subscriptions','transactions','apps','storage','reset-cards','notifications','settings'];
const adminAreas = ['users','apps','products','prices','orders','subscriptions','refunds','disputes','gifts','registration-gifts',
  'credits','reset-cards','models','rate-limits','meters','storage','notifications','audit','reconciliation','health','settings'];

export function workspacePath(path) {
  const user=/^\/user\/([A-Za-z0-9_-]{1,100})(?:\/([a-z-]+))?$/.exec(path);
  if (user && user[1]!=='docs' && (!user[2] || userAreas.includes(user[2]))) return {kind:'user',subject:user[1]};
  const admin=/^\/dash(?:\/([a-z-]+))?$/.exec(path);
  if (admin && (!admin[1] || adminAreas.includes(admin[1]))) return {kind:'admin'};
  return null;
}

export async function billingAdminScopes(env, uuid) {
  const {results}=await env.DB.prepare('SELECT scope FROM billing_admin_roles WHERE user_uuid=? AND revoked_at IS NULL ORDER BY scope')
    .bind(uuid).all();
  return results.map(row=>row.scope);
}

export function defaultWorkspace(principal, scopes) {
  return scopes.length ? '/dash' : '/user/'+encodeURIComponent(principal.userUuid);
}

async function login(request, env, ingress) {
  const returnPath = safeReturn(new URL(request.url).searchParams.get('return_to'), ingress.publicOrigin);
  if (returnPath === null) return apiError('invalid_return_path', 400);
  const { browser } = authOrigins(env, ingress);
  const state = random();
  const browserId = random();
  const browserHash = await hash(browserId);
  const verifier = random();
  const redirectUri = ingress.publicOrigin + '/auth/callback';
  const now = seconds();
  await env.DB.prepare('INSERT INTO billing_login_intents VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(browserHash, await hash(state), ingress.publicOrigin, redirectUri, returnPath,
      await seal(env, 'login:' + browserHash, verifier), now + loginSeconds).run();
  const url = new URL('/v2/auth/authorize', browser);
  url.search = new URLSearchParams({ client_id: 'billing', redirect_uri: redirectUri, state, response_type: 'code',
    code_challenge_method: 'S256', code_challenge: await hash(verifier) });
  return redirect(url.href, [cookieHeader(browserCookie, browserId, loginSeconds)]);
}

function grantTokens(value) {
  if (value?.token_type !== 'Bearer' || typeof value.access_token !== 'string' || value.access_token.length > 4096
      || !value.access_token || typeof value.refresh_token !== 'string' || value.refresh_token.length > 255
      || !value.refresh_token || !Number.isSafeInteger(value.expires_in) || value.expires_in <= 0 || value.expires_in > 900) {
    throw new Error('Unexpected Auth grant');
  }
  return { accessToken: value.access_token, refreshToken: value.refresh_token, expiresAt: seconds() + value.expires_in };
}

async function introspect(env, ingress, token) {
  const response = await authRequest(env, ingress, 'introspect', {}, token);
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error('Central check unavailable');
  const item = await response.json();
  if (item.active !== true || item.client_id !== 'billing' || typeof item.sub !== 'string' || !item.sub || typeof item.sid !== 'string' || !item.sid) {
    throw new Error('Unexpected central principal');
  }
  if (item.sub==='admin' ? item.identity_type!=='admin' : item.identity_type!==undefined && item.identity_type!=='user') return null;
  return { userUuid: item.sub, authSid: item.sid };
}

async function callback(request, env, ingress) {
  const browserId = cookie(request, browserCookie);
  const params = new URL(request.url).searchParams;
  const state = params.get('state');
  const code = params.get('code');
  if (!browserId || !sessionEntropy.test(state ?? '') || !code || code.length > 128
      || params.getAll('state').length !== 1 || params.getAll('code').length !== 1) return apiError('invalid_login_state', 400);
  const browserHash = await hash(browserId);
  const item = await env.DB.prepare(`DELETE FROM billing_login_intents
    WHERE browser_hash = ? AND state_hash = ? AND origin = ? AND expires_at > ? RETURNING *`)
    .bind(browserHash, await hash(state), ingress.publicOrigin, seconds()).first();
  if (!item) return apiError('invalid_login_state', 400);
  const response = await authRequest(env, ingress, 'token', { grant_type: 'authorization_code', code,
    code_verifier: await unseal(env, 'login:' + browserHash, item.verifier_ciphertext), redirect_uri: item.redirect_uri });
  if (response.status === 400 || response.status === 401 || response.status === 403) return apiError('login_exchange_rejected', 401);
  if (!response.ok) return apiError('auth_unavailable', 503);
  const tokens = grantTokens(await response.json());
  const principal = await introspect(env, ingress, tokens.accessToken);
  if (!principal) return apiError('login_exchange_rejected', 401);
  const scopes=await billingAdminScopes(env,principal.userUuid);
  if (principal.userUuid==='admin' && !scopes.length) return apiError('billing_admin_required',403);
  const path=workspacePath(new URL(item.return_path,ingress.publicOrigin).pathname);
  const acceptable=!path || (path.kind==='admin' ? scopes.length>0 : path.subject===principal.userUuid && principal.userUuid!=='admin');
  const destination=item.return_path==='/' || !acceptable ? defaultWorkspace(principal,scopes) : item.return_path;
  const key = random();
  const keyHash = await hash(key);
  await env.DB.prepare(`INSERT INTO billing_web_sessions (session_hash, user_uuid, auth_sid, origin, credentials_ciphertext, access_expires_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(keyHash, principal.userUuid, principal.authSid, ingress.publicOrigin,
    await seal(env, 'session:' + keyHash, tokens), tokens.expiresAt, seconds() + sessionSeconds).run();
  return redirect(destination, [cookieHeader(sessionCookie, key, sessionSeconds), cookieHeader(browserCookie, '', 0)]);
}

async function refresh(env, ingress, item, tokens, key) {
  const current = item.refresh_request_id ? item : await env.DB.prepare(`UPDATE billing_web_sessions
    SET refresh_request_id = COALESCE(refresh_request_id, ?) WHERE session_hash = ? AND credentials_ciphertext = ?
    RETURNING refresh_request_id`).bind(crypto.randomUUID(), key, item.credentials_ciphertext).first();
  if (!current) {
    const rotated = await loadSession(env, ingress, key);
    return rotated && unseal(env, 'session:' + key, rotated.credentials_ciphertext);
  }
  const response = await authRequest(env, ingress, 'token', { grant_type: 'refresh_token', refresh_token: tokens.refreshToken,
    refresh_request_id: current.refresh_request_id });
  if ([400,401,403].includes(response.status)) return null;
  if (!response.ok) throw new Error('Auth refresh unavailable');
  const next = grantTokens(await response.json());
  await env.DB.prepare(`UPDATE billing_web_sessions SET credentials_ciphertext = ?, access_expires_at = ?, refresh_request_id = NULL
    WHERE session_hash = ? AND credentials_ciphertext = ? AND refresh_request_id = ?`).bind(await seal(env, 'session:' + key, next),
    next.expiresAt, key, item.credentials_ciphertext, current.refresh_request_id).run();
  return next;
}

function loadSession(env, ingress, key) {
  return env.DB.prepare('SELECT * FROM billing_web_sessions WHERE session_hash = ? AND origin = ? AND expires_at > ?')
    .bind(key, ingress.publicOrigin, seconds()).first();
}

export async function accountPrincipal(request, env, ingress, { allowBearer = false } = {}) {
  if (!configured(env)) return apiError('account_service_unavailable', 503);
  try {
    const supplied = request.headers.get('authorization');
    if (allowBearer && supplied) {
      const access = /^Bearer ([A-Za-z0-9._-]{1,4096})$/.exec(supplied)?.[1];
      const verified = access && await introspect(env, ingress, access);
      return verified && verified.userUuid!=='admin' ? { ...verified, bearer:true } : apiError('authentication_required',401);
    }
    const browser = cookie(request, sessionCookie);
    if (!browser) return apiError('authentication_required', 401);
    const key = await hash(browser);
    const row = await loadSession(env, ingress, key);
    if (!row) return apiError('authentication_required', 401);
    let tokens = await unseal(env, 'session:' + key, row.credentials_ciphertext);
    if (row.access_expires_at <= seconds() + refreshEarly) tokens = await refresh(env, ingress, row, tokens, key);
    const verified = tokens && await introspect(env, ingress, tokens.accessToken);
    if (!verified || verified.userUuid !== row.user_uuid || verified.authSid !== row.auth_sid) return apiError('authentication_required', 401);
    if (verified.userUuid==='admin' && !(await billingAdminScopes(env,verified.userUuid)).length) return apiError('billing_admin_required',403);
    if (!await loadSession(env, ingress, key)) return apiError('authentication_required', 401);
    return { ...verified, sessionHash: key, accessToken: tokens.accessToken };
  } catch { return apiError('account_service_unavailable', 503); }
}

export function validWriteOrigin(request, ingress) {
  return request.headers.get('origin') === ingress.publicOrigin;
}

export async function accountRoute(path, request, env, ingress) {
  if (!configured(env)) return apiError('account_service_unavailable', 503);
  try {
    if (path === '/auth/login' && request.method === 'GET') return await login(request, env, ingress);
    if (path === '/auth/callback' && request.method === 'GET') return await callback(request, env, ingress);
    if (path === '/auth/logout' && request.method === 'POST') {
      if (!validWriteOrigin(request, ingress)) return apiError('invalid_origin', 403);
      const principal = await accountPrincipal(request, env, ingress);
      const browser = cookie(request, sessionCookie);
      if (!(principal instanceof Response)) {
        const revoked = await authRequest(env, ingress, 'revoke', { scope: 'app' }, principal.accessToken);
        if (!revoked.ok && revoked.status !== 401) return apiError('revoke_unavailable', 503);
      } else if (principal.status === 503) {
        return principal;
      }
      if (browser) await env.DB.prepare('DELETE FROM billing_web_sessions WHERE session_hash = ? AND origin = ?')
        .bind(await hash(browser), ingress.publicOrigin).run();
      return new Response(null, { status: 204, headers: { ...noStore, 'set-cookie': cookieHeader(sessionCookie, '', 0) } });
    }
    return apiError('not_found', 404);
  } catch { return apiError('account_service_unavailable', 503); }
}
