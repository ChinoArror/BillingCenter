/**
 * MCP resource-server helpers for SubApps (design/mcp-authorization 05 §8, 08 §2, 10 §3).
 * Zero dependencies: WebCrypto ES256 verification works in Cloudflare Workers and Node 20+.
 * Not published: publication needs separate owner approval.
 */

export type ToolRequirement = { all?: string[]; any_of?: string[][] };
export type ManifestTool = { name: string; title: string; required: ToolRequirement; annotations: Record<string, boolean>;
  status_check: 'none' | 'cached' | 'sync'; downstream: string[] };
/** The `mcp` entry of POST /v2/auth/app-config for one resource. */
export type ResourceConfig = { resource: string; status: string; revision: number | null; scopes_supported: string[];
  initial_scopes: string[]; tools: ManifestTool[]; implies: Record<string, string[]> };

export type VerifiedToken = { sub: string; client_id: string; scopes: string[]; gid: string; gv: number; app_id: string;
  acr: string; exp: number; jti: string };

export class McpAuthError extends Error {
  constructor(readonly status: 401 | 403, readonly code: string, readonly headers: Record<string, string>, message = code) { super(message); }
}

const b64urlBytes = (value: string) => {
  const text = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(text, ch => ch.charCodeAt(0));
};
const b64urlJson = (value: string) => JSON.parse(new TextDecoder().decode(b64urlBytes(value)));

/** Canonical resource identifier, identical to AuthCenter's rule (lower-case host, no trailing slash, no query/fragment). */
export function canonicalResource(value: string) {
  const url = new URL(value);
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host.toLowerCase()}${path}`;
}

/** Path-specific well-known URL for the protected resource metadata (RFC 9728 §3.1). */
export function metadataUrl(resource: string) {
  const url = new URL(canonicalResource(resource));
  return `${url.origin}/.well-known/oauth-protected-resource${url.pathname}`;
}

/** RFC 9728 document: a single authorization server, active scopes, header bearer only, no offline_access. */
export function protectedResourceMetadata(input: { config: ResourceConfig; issuer: string; name: string; documentation?: string }) {
  return {
    resource: canonicalResource(input.config.resource),
    authorization_servers: [input.issuer],
    scopes_supported: input.config.scopes_supported.filter(scope => scope !== 'offline_access'),
    bearer_methods_supported: ['header'],
    resource_name: input.name,
    ...(input.documentation ? { resource_documentation: input.documentation } : {}),
  };
}

const quote = (value: string) => '"' + value.replace(/["\\]/g, '') + '"';

/** 401 challenge with resource_metadata and the initial scopes (MCP: the challenge must carry them for sign-in to start). */
export function unauthorized(config: ResourceConfig, description?: string) {
  const header = `Bearer resource_metadata=${quote(metadataUrl(config.resource))}, scope=${quote(config.initial_scopes.join(' '))}`
    + (description ? `, error="invalid_token", error_description=${quote(description)}` : '');
  return new McpAuthError(401, 'invalid_token', { 'WWW-Authenticate': header }, description);
}

/** 403 step-up challenge listing every scope the operation needs, with reauthorization guidance. */
export function insufficientScope(config: ResourceConfig, scopes: string[], guidance?: string) {
  const header = `Bearer error="insufficient_scope", scope=${quote(scopes.join(' '))}, resource_metadata=${quote(metadataUrl(config.resource))}`
    + (guidance ? `, error_description=${quote(guidance)}` : '');
  return new McpAuthError(403, 'insufficient_scope', { 'WWW-Authenticate': header }, guidance ?? 'Additional permission is needed.');
}

type Jwk = JsonWebKey & { kid?: string };

/** Verifies AuthCenter MCP access tokens locally with the published JWKS (cached; refetched once on an unknown kid). */
export function createVerifier(options: { issuer: string; config: () => ResourceConfig | Promise<ResourceConfig>; fetch?: typeof fetch;
  jwksTtlSeconds?: number; clockSkewSeconds?: number; now?: () => number }) {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  let cache: { at: number; keys: Map<string, CryptoKey> } | null = null;
  const load = async (force: boolean) => {
    if (cache && !force && now() - cache.at < (options.jwksTtlSeconds ?? 300)) return cache.keys;
    const response = await fetcher(options.issuer + '/.well-known/jwks.json', { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error('jwks_unavailable');
    const body = await response.json() as { keys: Jwk[] };
    const keys = new Map<string, CryptoKey>();
    for (const jwk of body.keys ?? []) {
      if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.kid) continue;
      keys.set(jwk.kid, await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']));
    }
    cache = { at: now(), keys };
    return keys;
  };
  return async function verify(authorization: string | null | undefined): Promise<VerifiedToken> {
    const config = await options.config();
    const match = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(authorization ?? '');
    if (!match) throw unauthorized(config);
    let header: any; let payload: any;
    try { header = b64urlJson(match[1]); payload = b64urlJson(match[2]); } catch { throw unauthorized(config, 'malformed token'); }
    if (header.alg !== 'ES256' || !['at+jwt', 'application/at+jwt'].includes(header.typ) || typeof header.kid !== 'string') throw unauthorized(config, 'unsupported token');
    let key = (await load(false)).get(header.kid);
    if (!key) key = (await load(true)).get(header.kid);
    if (!key) throw unauthorized(config, 'unknown signing key');
    const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64urlBytes(match[3]), new TextEncoder().encode(match[1] + '.' + match[2]));
    const skew = options.clockSkewSeconds ?? 30;
    const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!valid || payload.iss !== options.issuer || !audience.includes(canonicalResource(config.resource)) || payload.token_use !== 'mcp'
        || typeof payload.exp !== 'number' || payload.exp + skew <= now() || typeof payload.sub !== 'string' || typeof payload.gid !== 'string') {
      throw unauthorized(config, 'token not valid for this resource');
    }
    return { sub: payload.sub, client_id: String(payload.client_id), scopes: String(payload.scope || '').split(' ').filter(Boolean), gid: payload.gid,
      gv: Number(payload.gv), app_id: String(payload.app_id), acr: String(payload.acr || 'aal1'), exp: payload.exp, jti: String(payload.jti) };
  };
}

/** Expands granted scopes with the manifest's `implies` hierarchy. */
export function effectiveScopes(granted: string[], config: ResourceConfig) {
  const out = new Set(granted); const queue = [...granted];
  while (queue.length) for (const next of config.implies[queue.pop()!] ?? []) if (!out.has(next)) { out.add(next); queue.push(next); }
  return out;
}

/** Tools visible to a token (tools/list may vary by authorization). Unapproved tools are never listed in enforce mode. */
export function visibleTools(config: ResourceConfig, granted: string[]) {
  const scopes = effectiveScopes(granted, config);
  return config.tools.filter(tool => missingScopes(tool, scopes).length === 0);
}

function missingScopes(tool: ManifestTool, scopes: Set<string>) {
  const groups = tool.required.any_of ?? [tool.required.all ?? []];
  const options = groups.map(group => group.filter(scope => !scopes.has(scope)));
  return options.some(option => option.length === 0) ? [] : options.sort((a, b) => a.length - b.length)[0];
}

/**
 * Authorizes a tool call: unknown (unapproved) tools are refused in enforce mode; missing scopes produce a 403 step-up
 * challenge listing all scopes the call needs, with guidance when a previously granted permission ended.
 */
export function authorizeTool(config: ResourceConfig, token: VerifiedToken, toolName: string, options: { mode?: 'enforce' | 'warn'; endedScopes?: Record<string, string> } = {}) {
  const tool = config.tools.find(item => item.name === toolName);
  if (!tool) {
    if ((options.mode ?? 'enforce') === 'enforce') throw new McpAuthError(403, 'tool_not_approved', {}, 'This tool is not part of the approved capability manifest.');
    return { tool: null, statusCheck: 'sync' as const };
  }
  const scopes = effectiveScopes(token.scopes, config);
  const missing = missingScopes(tool, scopes);
  if (missing.length) {
    const ended = missing.find(scope => options.endedScopes?.[scope]);
    throw insufficientScope(config, [...new Set([...token.scopes, ...missing])], ended ? options.endedScopes![ended] : undefined);
  }
  return { tool, statusCheck: tool.status_check };
}

/** Reauthorization guidance for a permission that ended (decision D12): what ended, when, why and what to do. */
export function reauthorizationGuidance(input: { permission: string; reason: 'expired' | 'lapsed_idle' | 'needs_reconsent' | 'removed'; endedAt?: number; appName: string }) {
  const date = input.endedAt ? new Date(input.endedAt * 1000).toISOString().slice(0, 10) : null;
  const why = { expired: 'reached the end of its approved period', lapsed_idle: 'ended because this connection was not used for 14 days',
    needs_reconsent: 'changed and needs your approval again', removed: 'was removed' }[input.reason];
  return `The permission "${input.permission}" ${why}${date ? ` (${date})` : ''}. Reconnect ${input.appName} in your AI app to approve it again.`;
}

/**
 * Meaningful-activity reporting (required, decision D12): one mark per grant, hour and source, sent on the first
 * successful authorized tools/call, resources/read or prompts/get of the hour. Refresh, initialize and tools/list never count.
 */
export class ActivityReporter {
  private sent = new Map<string, number>();
  private pending: Array<{ gid: string; hour: number; source: 'tool' | 'resource' | 'prompt' }> = [];
  private counts = new Map<string, { gid: string; day: string; tool_calls: number; denied_calls: number }>();
  constructor(private readonly options: { endpoint: string; appId: string; serviceCredential: string; fetch?: typeof fetch; now?: () => number }) {}

  record(gid: string, source: 'tool' | 'resource' | 'prompt' = 'tool') {
    const hour = Math.floor((this.options.now?.() ?? Date.now() / 1000) / 3600) * 3600;
    const key = gid + '|' + source;
    if (this.sent.get(key) === hour) return false;
    this.sent.set(key, hour);
    if (this.sent.size > 10000) this.sent.clear();
    this.pending.push({ gid, hour, source });
    return true;
  }

  /** Counts a completed or refused tool call for the per-day figures shown under Connected agents. */
  count(gid: string, kind: 'call' | 'denied') {
    const day = new Date((this.options.now?.() ?? Date.now() / 1000) * 1000).toISOString().slice(0, 10);
    const key = gid + '|' + day;
    const entry = this.counts.get(key) ?? { gid, day, tool_calls: 0, denied_calls: 0 };
    if (kind === 'call') entry.tool_calls += 1; else entry.denied_calls += 1;
    this.counts.set(key, entry);
    if (this.counts.size > 10000) this.counts.clear();
  }

  /** Call from ctx.waitUntil(reporter.flush()) after a call. Failed sends are re-queued once. */
  async flush() {
    if (!this.pending.length && !this.counts.size) return 0;
    const marks = this.pending.splice(0, 100);
    const daily = [...this.counts.values()].slice(0, 100);
    for (const item of daily) this.counts.delete(item.gid + '|' + item.day);
    const response = await (this.options.fetch ?? fetch)(this.options.endpoint.replace(/\/$/, '') + '/v2/auth/mcp-activity', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + this.options.serviceCredential },
      // daily_mode 'increment': each entry counts calls since the previous send, and AuthCenter adds them up.
      body: JSON.stringify({ client_id: this.options.appId, marks, daily, daily_mode: 'increment' }),
    }).catch(() => null);
    if (!response?.ok) {
      this.pending.unshift(...marks);
      for (const item of daily) {
        const key = item.gid + '|' + item.day;
        const current = this.counts.get(key);
        this.counts.set(key, current ? { ...current, tool_calls: current.tool_calls + item.tool_calls, denied_calls: current.denied_calls + item.denied_calls } : item);
      }
      return 0;
    }
    return marks.length + daily.length;
  }
}

/** Minimal manifest builder; the server validates every rule again (design 09 §4). */
export function buildManifest(input: { appId: string; resource: string; scopes: unknown[]; tools: Array<{ name: string; title: string;
  required_scopes: ToolRequirement; annotations: Record<string, boolean>; status_check?: 'none' | 'cached' | 'sync'; downstream?: string[] }>;
  actions?: unknown[]; billingTools?: Array<'status' | 'usage_history'>; identityTools?: IdentityCapability[] }) {
  for (const tool of input.tools) {
    if (typeof tool.annotations?.readOnlyHint !== 'boolean' || typeof tool.annotations?.destructiveHint !== 'boolean') throw new Error('annotations required: ' + tool.name);
    if (tool.annotations.destructiveHint && tool.status_check !== 'sync') throw new Error('destructive tools need status_check "sync": ' + tool.name);
  }
  return { manifest_version: 1 as const, app_id: input.appId, resource: canonicalResource(input.resource), actions: input.actions ?? [],
    scopes: input.scopes, tools: input.tools, billing_tools: input.billingTools ?? [],
    ...(input.identityTools?.length ? { identity_tools: input.identityTools } : {}) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Standard identity tools: reserved, independent `<app>:profile:read` and `<app>:email:read` scopes.

export type IdentityCapability = 'profile' | 'email';
export type IdentityToolName = 'get_profile' | 'get_email';
export type Profile = { account_id: string; username: string | null; name: string | null; avatar_url: string | null };
export type EmailInfo = { email: string | null; email_verified: boolean };

/**
 * Standard identity tools. Declare them in the manifest with `identity_tools: ['profile', 'email']` (either or both); the
 * platform defines the reserved scopes `<app>:profile:read` and `<app>:email:read`, shows them in the Account information
 * group, and never preselects them. Values are read from AuthCenter on every call (introspection), so removal, revocation
 * and profile changes take effect at once and nothing needs to be stored by the App. `whoami` is unaffected.
 */
export function identityTools(input: { appId: string; issuer: string; serviceCredential: string; fetch?: typeof fetch }) {
  const scope = { profile: `${input.appId}:profile:read`, email: `${input.appId}:email:read` };
  const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const definitions: Array<{ name: IdentityToolName; capability: IdentityCapability; title: string; required_scopes: ToolRequirement; annotations: Record<string, boolean>; status_check: 'none' }> = [
    { name: 'get_profile', capability: 'profile', title: 'Your profile', required_scopes: { all: [scope.profile] }, annotations: ro, status_check: 'none' },
    { name: 'get_email', capability: 'email', title: 'Your email address', required_scopes: { all: [scope.email] }, annotations: ro, status_check: 'none' },
  ];
  const status = new StatusChecker({ issuer: input.issuer, appId: input.appId, serviceCredential: input.serviceCredential, fetch: input.fetch });
  async function call(name: 'get_profile', subjectToken: string): Promise<Profile>;
  async function call(name: 'get_email', subjectToken: string): Promise<EmailInfo>;
  async function call(name: IdentityToolName, subjectToken: string): Promise<Profile | EmailInfo> {
    const body = await status.introspect(subjectToken);
    if (body.active !== true) throw Object.assign(new Error('access_removed'), { code: 'access_removed' });
    if (name === 'get_profile') {
      if (!body.profile) throw Object.assign(new Error('permission_removed: ask the person to allow "View your profile" again'), { code: 'permission_removed' });
      return { account_id: String(body.profile.account_id), username: body.profile.username ?? null, name: body.profile.name ?? null, avatar_url: body.profile.avatar_url ?? null };
    }
    if (!('email' in body)) throw Object.assign(new Error('permission_removed: ask the person to allow "View your email address" again'), { code: 'permission_removed' });
    return { email: body.email ?? null, email_verified: body.email_verified === true };
  }
  return { definitions: definitions.map(({ capability, ...rest }) => rest), capabilities: definitions.map(d => d.capability), call };
}

// ---------------------------------------------------------------------------------------------------------------------
// Phase 3: status checks, token exchange, revocation events, standard read-only Billing tools.

const basic = (appId: string, credential: string) => 'Basic ' + btoa(encodeURIComponent(appId) + ':' + encodeURIComponent(credential));

/**
 * Grant status checks against AuthCenter (RFC 7662). `sync` tools check every call; `cached` tools reuse a result for
 * 30 seconds (design 05 §9). Personal MCP tokens are opaque and are always introspected.
 */
export class StatusChecker {
  private cache = new Map<string, { at: number; active: boolean; body: any }>();
  constructor(private readonly options: { issuer: string; appId: string; serviceCredential: string; fetch?: typeof fetch; ttlSeconds?: number; now?: () => number }) {}
  private now() { return this.options.now?.() ?? Math.floor(Date.now() / 1000); }
  async introspect(token: string) {
    const response = await (this.options.fetch ?? fetch)(this.options.issuer + '/oauth/introspect', { method: 'POST',
      headers: { authorization: basic(this.options.appId, this.options.serviceCredential), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }) });
    if (!response.ok) throw new Error('introspection_unavailable');
    return response.json() as Promise<any>;
  }
  /** Returns true when the grant behind `token` is still active. */
  async check(token: string, gid: string, mode: 'cached' | 'sync') {
    const hit = this.cache.get(gid);
    if (mode === 'cached' && hit && this.now() - hit.at < (this.options.ttlSeconds ?? 30)) return hit.active;
    const body = await this.introspect(token);
    this.cache.set(gid, { at: this.now(), active: body.active === true, body });
    if (this.cache.size > 5000) this.cache.clear();
    return body.active === true;
  }
  forget(gid: string) { this.cache.delete(gid); }
}

/** Grants revoked by AuthCenter events, kept until the latest affected token could expire. */
/**
 * Grants removed by revocation events, until their last access token has expired. Pass the event's grant_version:
 * AuthCenter can reactivate the same grant after a new consent, and its tokens then carry a higher `gv`, which
 * this list must not refuse. Without a version, every token of the grant is refused until `notAfter`.
 */
export class Denylist {
  private items = new Map<string, { notAfter: number; version: number }>();
  add(gid: string, notAfter: number, version?: number) {
    const current = this.items.get(gid);
    const v = typeof version === 'number' && Number.isFinite(version) ? version : Number.POSITIVE_INFINITY;
    this.items.set(gid, { notAfter: Math.max(notAfter, current?.notAfter ?? 0), version: Math.max(v, current?.version ?? Number.NEGATIVE_INFINITY) });
  }
  has(gid: string, now = Math.floor(Date.now() / 1000), tokenVersion?: number) {
    const entry = this.items.get(gid);
    if (!entry) return false;
    if (entry.notAfter <= now) { this.items.delete(gid); return false; }
    return tokenVersion === undefined || !Number.isFinite(tokenVersion) || tokenVersion <= entry.version;
  }
}

/** Verifies a revocation event: HMAC-SHA256 keyed by the SHA-256 (base64url) of the App's service credential. */
export async function verifyRevocationEvent(serviceCredential: string, body: string, signatureHeader: string | null) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serviceCredential)));
  const keyText = btoa(String.fromCharCode(...hash)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(keyText), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const match = /^sha256=([A-Za-z0-9_-]+)$/.exec(signatureHeader ?? '');
  if (!match) return null;
  const ok = await crypto.subtle.verify('HMAC', key, b64urlBytes(match[1]), new TextEncoder().encode(body));
  if (!ok) return null;
  const event = JSON.parse(body) as { event_id: string; event: string; grant_id: string; grant_version: number; not_after: number; occurred_at: number };
  return typeof event.grant_id === 'string' && Number.isSafeInteger(event.not_after) ? event : null;
}

/** RFC 8693 exchange of the presented MCP token for a short-lived delegated token (audience = this App) for Billing calls. */
export async function exchangeForDelegatedToken(input: { issuer: string; appId: string; serviceCredential: string; subjectToken: string; capabilities: string[]; fetch?: typeof fetch }) {
  const response = await (input.fetch ?? fetch)(input.issuer + '/oauth/token', { method: 'POST',
    headers: { authorization: basic(input.appId, input.serviceCredential), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: input.subjectToken,
      subject_token_type: 'urn:ietf:params:oauth:token-type:access_token', audience: input.appId, scope: input.capabilities.join(' ') }) });
  const body = await response.json().catch(() => ({})) as any;
  if (!response.ok) throw Object.assign(new Error(body.error || 'exchange_failed'), { status: response.status });
  return { accessToken: String(body.access_token), expiresIn: Number(body.expires_in), scope: String(body.scope) };
}

export type BillingToolName = 'billing_status' | 'billing_allowance' | 'billing_meters' | 'billing_storage' | 'billing_usage_history';

/**
 * Standard read-only Billing tools (design 15 §4.2). Declare them in the manifest with `billing_tools: ['status', 'usage_history']`;
 * the platform defines the reserved scopes `<app>:billing:read` and `<app>:billing_history:read`. Tools never buy, pay,
 * redeem or change plans; results include a link to the Billing workspace for that.
 */
export function billingTools(input: { appId: string; issuer: string; billingOrigin: string; serviceCredential: string; fetch?: typeof fetch }) {
  const scope = { status: `${input.appId}:billing:read`, history: `${input.appId}:billing_history:read` };
  const definitions: Array<{ name: BillingToolName; title: string; required_scopes: ToolRequirement; annotations: Record<string, boolean>; status_check: 'none'; path: string }> = [
    { name: 'billing_status', title: 'Billing status for this App', required_scopes: { all: [scope.status] }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, status_check: 'none', path: 'billing-status' },
    { name: 'billing_allowance', title: 'AI allowance for this App', required_scopes: { all: [scope.status] }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, status_check: 'none', path: 'allowance' },
    { name: 'billing_meters', title: 'Usage meters for this App', required_scopes: { all: [scope.status] }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, status_check: 'none', path: 'meters' },
    { name: 'billing_storage', title: 'Storage for this App', required_scopes: { all: [scope.status] }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, status_check: 'none', path: 'storage' },
    { name: 'billing_usage_history', title: 'Usage history for this App', required_scopes: { all: [scope.history] }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, status_check: 'none', path: 'usage-history' },
  ];
  async function call(name: BillingToolName, subjectToken: string, args: { kind?: 'ai' | 'meter' | 'storage'; from?: number; to?: number } = {}) {
    const tool = definitions.find(item => item.name === name);
    if (!tool) throw new Error('unknown_billing_tool');
    const delegated = await exchangeForDelegatedToken({ issuer: input.issuer, appId: input.appId, serviceCredential: input.serviceCredential, subjectToken, capabilities: ['billing:read'], fetch: input.fetch });
    const query = name === 'billing_usage_history' ? '?' + new URLSearchParams({ kind: args.kind ?? 'ai', ...(args.from ? { from: String(args.from) } : {}), ...(args.to ? { to: String(args.to) } : {}) }) : '';
    const response = await (input.fetch ?? fetch)(`${input.billingOrigin}/v1/apps/${encodeURIComponent(input.appId)}/me/${tool.path}${query}`, {
      headers: { authorization: 'Bearer ' + delegated.accessToken, 'x-aryuki-service-authorization': 'Bearer ' + input.serviceCredential } });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error((data as any)?.code || 'billing_unavailable'), { status: response.status });
    return { data, manage_url: `${input.billingOrigin}/user` };
  }
  return { definitions: definitions.map(({ path, ...rest }) => rest), call };
}

// ---------------------------------------------------------------------------------------------------------------------
// Minimal MCP server over Streamable HTTP (stateless JSON responses) with AuthCenter authorization built in.

export const SUPPORTED_PROTOCOL_VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'];

/** Loads this App's MCP resource configuration (approved manifest) from AuthCenter, cached briefly. */
export function resourceConfigLoader(input: { issuer: string; appId: string; serviceCredential: string; resource: string; fetch?: typeof fetch; ttlSeconds?: number }) {
  let cache: { at: number; config: ResourceConfig } | null = null;
  return async function load(): Promise<ResourceConfig> {
    if (cache && Date.now() / 1000 - cache.at < (input.ttlSeconds ?? 60)) return cache.config;
    const response = await (input.fetch ?? fetch)(input.issuer + '/v2/auth/app-config', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + input.serviceCredential }, body: JSON.stringify({ client_id: input.appId }) });
    if (!response.ok) throw new Error('app_config_unavailable');
    const body = await response.json() as any;
    const found = (body.mcp ?? []).find((item: ResourceConfig) => canonicalResource(item.resource) === canonicalResource(input.resource));
    const config: ResourceConfig = found ?? { resource: canonicalResource(input.resource), status: 'draft', revision: null, scopes_supported: [], initial_scopes: [], tools: [], implies: {} };
    cache = { at: Date.now() / 1000, config };
    return config;
  };
}

/** Submits the manifest; AuthCenter returns the existing revision when nothing changed, so it is safe to call on a schedule. */
export async function submitManifest(input: { issuer: string; appId: string; serviceCredential: string; manifest: unknown; fetch?: typeof fetch }) {
  const response = await (input.fetch ?? fetch)(input.issuer + '/v2/auth/mcp-manifest', { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + input.serviceCredential },
    body: JSON.stringify({ client_id: input.appId, resource: (input.manifest as any).resource, manifest: input.manifest }) });
  return { status: response.status, body: await response.json().catch(() => null) as any };
}

export type ToolContext = { token: VerifiedToken; rawToken: string; request: Request; waitUntil: (p: Promise<unknown>) => void };
export type ServerTool = { name: string; description: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown>;
  handler: (args: any, ctx: ToolContext) => Promise<unknown> };

/**
 * Creates the fetch handler for an MCP endpoint: verifies every request (401 with resource metadata), lists only
 * approved tools the token may call, enforces tool scopes (403 insufficient_scope with guidance), performs status
 * checks for `cached`/`sync` tools, and reports meaningful activity.
 */
export function createMcpServer(input: { name: string; version: string; issuer: string; appId: string; serviceCredential: string;
  config: () => Promise<ResourceConfig>; tools: ServerTool[]; fetch?: typeof fetch; instructions?: string; denylist?: Denylist }) {
  const verifier = createVerifier({ issuer: input.issuer, config: input.config, fetch: input.fetch });
  const status = new StatusChecker({ issuer: input.issuer, appId: input.appId, serviceCredential: input.serviceCredential, fetch: input.fetch });
  const reporter = new ActivityReporter({ endpoint: input.issuer, appId: input.appId, serviceCredential: input.serviceCredential, fetch: input.fetch });
  const json = (body: unknown, statusCode = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: statusCode,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
  const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

  async function authenticate(request: Request): Promise<{ token: VerifiedToken; raw: string }> {
    const header = request.headers.get('authorization');
    const raw = /^Bearer (.+)$/.exec(header ?? '')?.[1] ?? '';
    if (raw.startsWith('mcp_pat_')) {
      const body = await status.introspect(raw);
      if (body.active !== true) throw unauthorized(await input.config(), 'token is not active');
      return { raw, token: { sub: body.sub, client_id: 'personal-token', scopes: String(body.scope).split(' ').filter(Boolean), gid: body.gid, gv: body.gv,
        app_id: input.appId, acr: body.acr ?? 'aal1', exp: body.exp, jti: 'personal' } };
    }
    const token = await verifier(header);
    if (input.denylist?.has(token.gid, undefined, token.gv)) throw unauthorized(await input.config(), 'access was removed');
    return { token, raw };
  }

  async function handleMessage(message: any, auth: { token: VerifiedToken; raw: string }, request: Request, waitUntil: ToolContext['waitUntil'], config: ResourceConfig): Promise<any> {
    const id = message?.id;
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return rpcError(id, -32600, 'Invalid request');
    if (id === undefined) return null; // notification
    switch (message.method) {
      case 'initialize': {
        const requested = message.params?.protocolVersion;
        return { jsonrpc: '2.0', id, result: { protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } }, serverInfo: { name: input.name, version: input.version }, ...(input.instructions ? { instructions: input.instructions } : {}) } };
      }
      case 'ping': return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list': {
        const visible = new Set(visibleTools(config, auth.token.scopes).map(t => t.name));
        return { jsonrpc: '2.0', id, result: { tools: input.tools.filter(t => visible.has(t.name)).map(t => {
          const def = config.tools.find(d => d.name === t.name)!;
          return { name: t.name, title: def.title, description: t.description, inputSchema: t.inputSchema, ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}), annotations: { title: def.title, ...def.annotations } };
        }) } };
      }
      case 'tools/call': {
        const name = message.params?.name;
        const tool = input.tools.find(t => t.name === name);
        if (!tool) return rpcError(id, -32602, 'Unknown tool');
        let check: ManifestTool['status_check'];
        try { check = authorizeTool(config, auth.token, name).statusCheck; }
        catch (error) {
          if (error instanceof McpAuthError && error.code === 'insufficient_scope') {
            const info = await status.introspect(auth.raw).catch(() => null);
            const required = config.tools.find(d => d.name === name)?.required;
            const needed = (required?.any_of?.[0] ?? required?.all ?? []);
            const ended = needed.map((s: string) => info?.scope_states?.[s]).find((st: any) => st && st.state !== 'active');
            const guidance = ended ? reauthorizationGuidance({ permission: ended.title, reason: ended.state, endedAt: ended.ends_at, appName: input.name }) : undefined;
            reporter.count(auth.token.gid, 'denied');
            waitUntil(reporter.flush());
            throw insufficientScope(config, [...new Set([...auth.token.scopes, ...needed])], guidance);
          }
          if (error instanceof McpAuthError) return rpcError(id, -32001, error.message);
          throw error;
        }
        if (check !== 'none' && !await status.check(auth.raw, auth.token.gid, check)) throw unauthorized(config, 'access was removed');
        try {
          const result = await tool.handler(message.params?.arguments ?? {}, { token: auth.token, rawToken: auth.raw, request, waitUntil });
          if (auth.token.client_id !== 'personal-token') reporter.record(auth.token.gid, 'tool');
          reporter.count(auth.token.gid, 'call');
          waitUntil(reporter.flush());
          return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result, isError: false } };
        } catch (error: any) {
          return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(error?.message || 'The tool failed.') }], isError: true } };
        }
      }
      default: return rpcError(id, -32601, 'Method not found');
    }
  }

  return async function handle(request: Request, waitUntil: ToolContext['waitUntil'] = () => {}) {
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
    const config = await input.config();
    let auth;
    try { auth = await authenticate(request); }
    catch (error) {
      if (error instanceof McpAuthError) return json({ error: error.code }, error.status, error.headers);
      return json({ error: 'temporarily_unavailable' }, 503);
    }
    const body = await request.json().catch(() => undefined);
    if (body === undefined) return json(rpcError(null, -32700, 'Parse error'), 400);
    try {
      if (Array.isArray(body)) {
        const out = (await Promise.all(body.map(m => handleMessage(m, auth!, request, waitUntil, config)))).filter(Boolean);
        return out.length ? json(out) : new Response(null, { status: 202 });
      }
      const out = await handleMessage(body, auth, request, waitUntil, config);
      return out ? json(out, 200, body?.method === 'initialize' ? {} : {}) : new Response(null, { status: 202 });
    } catch (error) {
      if (error instanceof McpAuthError) return json({ error: error.code }, error.status, error.headers);
      return json(rpcError(body?.id, -32603, 'Internal error'), 500);
    }
  };
}
