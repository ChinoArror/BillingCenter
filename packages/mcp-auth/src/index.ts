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

  /** Call from ctx.waitUntil(reporter.flush()) after a successful call. Failed sends are re-queued once. */
  async flush() {
    if (!this.pending.length) return 0;
    const marks = this.pending.splice(0, 100);
    const response = await (this.options.fetch ?? fetch)(this.options.endpoint.replace(/\/$/, '') + '/v2/auth/mcp-activity', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + this.options.serviceCredential },
      body: JSON.stringify({ client_id: this.options.appId, marks }),
    }).catch(() => null);
    if (!response?.ok) { this.pending.unshift(...marks); return 0; }
    return marks.length;
  }
}

/** Minimal manifest builder; the server validates every rule again (design 09 §4). */
export function buildManifest(input: { appId: string; resource: string; scopes: unknown[]; tools: Array<{ name: string; title: string;
  required_scopes: ToolRequirement; annotations: Record<string, boolean>; status_check?: 'none' | 'cached' | 'sync'; downstream?: string[] }>;
  actions?: unknown[]; billingTools?: Array<'status' | 'usage_history'> }) {
  for (const tool of input.tools) {
    if (typeof tool.annotations?.readOnlyHint !== 'boolean' || typeof tool.annotations?.destructiveHint !== 'boolean') throw new Error('annotations required: ' + tool.name);
    if (tool.annotations.destructiveHint && tool.status_check !== 'sync') throw new Error('destructive tools need status_check "sync": ' + tool.name);
  }
  return { manifest_version: 1 as const, app_id: input.appId, resource: canonicalResource(input.resource), actions: input.actions ?? [],
    scopes: input.scopes, tools: input.tools, billing_tools: input.billingTools ?? [] };
}
