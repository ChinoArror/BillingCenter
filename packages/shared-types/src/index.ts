import type { StorageUsage } from './storage.js';
export * from './storage.js';

export type Fetch = (request: Request) => Promise<Response>;
export interface ServiceBinding { fetch(request: Request): Promise<Response> }
export interface RequestOptions {
  accessToken?: string;
  serviceToken?: string;
  requestId?: string;
  idempotencyKey?: string;
  signal?: AbortSignal;
}
export interface Transport {
  send(path: string, method: string, options: RequestOptions, body?: unknown): Promise<Response>;
}

export function verifiedOrigin(value: string): URL {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new TypeError('Provide an HTTPS origin or a local loopback origin');
  }
  return url;
}

function requestFor(origin: URL, path: string, method: string, options: RequestOptions, body?: unknown) {
  options.signal?.throwIfAborted();
  const url = new URL(path, origin);
  if (!path.startsWith('/') || url.origin !== origin.origin || url.hash) throw new TypeError('Provide an API path');
  const headers = new Headers({accept:'application/json, text/event-stream'});
  if (options.accessToken) headers.set('authorization', 'Bearer ' + options.accessToken);
  if (options.serviceToken) headers.set('x-aryuki-service-authorization', 'Bearer ' + options.serviceToken);
  if (options.requestId) headers.set('x-request-id', options.requestId);
  if (options.idempotencyKey) headers.set('idempotency-key', options.idempotencyKey);
  if (body !== undefined) headers.set('content-type', 'application/json');
  return new Request(url, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: options.signal, redirect: 'manual', cache: 'no-store'
  });
}

export class HttpTransport implements Transport {
  private readonly origin: URL;
  constructor(origin: string, private readonly fetcher: Fetch = request => fetch(request)) {
    this.origin = verifiedOrigin(origin);
  }
  async send(path: string, method: string, options: RequestOptions, body?: unknown) {
    return this.fetcher(requestFor(this.origin, path, method, options, body));
  }
}

export class ServiceBindingTransport implements Transport {
  private readonly origin: URL;
  constructor(private readonly binding: ServiceBinding, origin = 'https://aryuki.internal') {
    this.origin = verifiedOrigin(origin);
  }
  async send(path: string, method: string, options: RequestOptions, body?: unknown) {
    return this.binding.fetch(requestFor(this.origin, path, method, options, body));
  }
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly requestId?: string,
              readonly retryable = false, readonly retryAfter?: string) {
    super(code);
    this.name = 'ApiError';
  }
}

export async function checked(response: Response): Promise<Response> {
  if (response.ok) return response;
  const data = await response.json().catch(() => null) as Record<string, unknown> | null;
  const code = typeof data?.code === 'string' && /^[A-Z0-9_-]{1,64}$/i.test(data.code) ? data.code : 'http_error';
  const requestId = typeof data?.request_id === 'string' ? data.request_id : response.headers.get('x-request-id') ?? undefined;
  throw new ApiError(response.status, code, requestId, data?.retryable === true, response.headers.get('retry-after') ?? undefined);
}

export async function requestJson<T>(transport: Transport, path: string, method: string, options: RequestOptions, body?: unknown) {
  const response = await checked(await transport.send(path, method, options, body));
  return await response.json() as T;
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) throw new TypeError('Missing ' + field);
  return value;
}

export interface QuotaWindow { remaining_percent: number; resets_at: string | null }
export interface UsageSummary {
  session: QuotaWindow;
  weekly: QuotaWindow;
  extra_credits: { available: number | string };
  allow_extra_usage: boolean;
  storage?: {used_bytes: number | string; limit_bytes: number | string} & Partial<Omit<StorageUsage,'used_bytes' | 'limit_bytes'>>;
  reset_cards?: {available: number};
  meters?: Array<{meter_code: string; available: number | string}>;
}
export interface Model { model_code: string; label: string; capabilities: string[] }
export interface Entitlement { app_id: string; access: boolean; source?: string }
export interface Operation { operation_id: string; state: 'reserved' | 'committed' | 'released' }
export interface SessionGrant {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: 'Bearer';
}
export type AiEvent =
  | {type: 'start' | 'end'; request_id: string}
  | {type: 'delta'; request_id: string; text: string}
  | {type: 'error'; request_id: string; code: string; retryable: boolean};
