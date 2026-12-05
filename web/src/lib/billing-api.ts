import type {
  CatalogItem,
  CatalogResponse,
  CheckoutSessionRequest,
  CheckoutSessionResult,
  EntitlementItem,
  EntitlementsResponse,
  LogoutResult,
  NavSection,
  NotificationCategory,
  NotificationItem,
  NotificationPreferenceRow,
  NotificationPreferencesResponse,
  NotificationsResponse,
  OrderItem,
  OrdersResponse,
  QuotaWindow,
  ResourceState,
  SessionResponse,
  UsageSummary,
} from './api-types';

export const ACCOUNT_LOGIN_URL = 'https://accounts.aryuki.com/login';

export const BILLING_AUTH_ENDPOINTS = {
  login: '/auth/login',
  logout: '/auth/logout',
} as const;

export const BILLING_LOGIN_URL = '/auth/login?return_to=%2F%23billing';

export const BILLING_ENDPOINTS = {
  session: '/v1/me/session',
  catalog: '/v1/catalog',
  orders: '/v1/me/orders',
  checkoutSession: '/v1/checkout/session',
  usage: '/v1/me/usage',
  entitlements: '/v1/me/entitlements',
  notifications: '/v1/me/notifications',
  notificationPreferences: '/v1/me/notification-preferences',
} as const;

export const STRIPE_CHECKOUT_ORIGIN_PREFIX = 'https://checkout.stripe.com/';

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asSafeDetail(value: unknown): string | null {
  const raw = asNonEmptyString(value);
  if (!raw) return null;
  return raw.length > 240 ? `${raw.slice(0, 237)}…` : raw;
}

function isQuantity(value: unknown): value is number | string {
  return (
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ||
    (typeof value === 'string' && /^\d+$/.test(value))
  );
}

function normalizeTimestamp(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return null;
}

export function buildLoginUrl(section: NavSection = 'billing'): string {
  const safeSection: NavSection =
    section === 'orders' ||
    section === 'usage' ||
    section === 'entitlements' ||
    section === 'notifications'
      ? section
      : 'billing';
  return `${BILLING_AUTH_ENDPOINTS.login}?return_to=${encodeURIComponent(`/#${safeSection}`)}`;
}

export function sanitizeActionUrl(value: unknown): string | null {
  const raw = asNonEmptyString(value);
  if (!raw) return null;
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return parsed.toString();
  } catch {
    return null;
  }
  return null;
}

export function validateStripeCheckoutUrl(value: unknown): string | null {
  const raw = asNonEmptyString(value);
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.hostname !== 'checkout.stripe.com') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.port !== '') return null;
  if (!parsed.pathname.startsWith('/') || parsed.pathname === '/') return null;
  const normalized = parsed.toString();
  if (!normalized.startsWith(STRIPE_CHECKOUT_ORIGIN_PREFIX)) return null;
  return normalized;
}

export function createOperationId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export class CheckoutOperationTracker {
  private readonly operations = new Map<string, string>();
  private readonly generateId: () => string;

  constructor(generateId: () => string = createOperationId) {
    this.generateId = generateId;
  }

  private key(priceCode: string, quantity: number): string {
    return `${priceCode}::${quantity}`;
  }

  getOrCreate(priceCode: string, quantity: number): string {
    const k = this.key(priceCode, quantity);
    const existing = this.operations.get(k);
    if (existing) return existing;
    const created = this.generateId();
    this.operations.set(k, created);
    return created;
  }

  peek(priceCode: string, quantity: number): string | null {
    return this.operations.get(this.key(priceCode, quantity)) ?? null;
  }

  reset(priceCode: string, quantity: number): void {
    this.operations.delete(this.key(priceCode, quantity));
  }

  clearAll(): void {
    this.operations.clear();
  }
}

export function parseSessionResponse(payload: unknown): SessionResponse | null {
  if (!isRecord(payload) || typeof payload.authenticated !== 'boolean') return null;
  return {
    authenticated: payload.authenticated,
    user_uuid: asNonEmptyString(payload.user_uuid) ?? asNonEmptyString(payload.sub),
    email: asNonEmptyString(payload.email),
    display_name: asNonEmptyString(payload.display_name) ?? asNonEmptyString(payload.name),
    sid: asNonEmptyString(payload.sid),
  };
}

export function parseCatalogResponse(payload: unknown): CatalogResponse | null {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return null;
  const items: CatalogItem[] = [];
  for (let i = 0; i < payload.items.length; i += 1) {
    const entry = payload.items[i];
    if (!isRecord(entry)) continue;
    const id =
      asNonEmptyString(entry.id) ??
      asNonEmptyString(entry.product_id) ??
      asNonEmptyString(entry.price_code) ??
      `item-${i + 1}`;
    const name =
      asNonEmptyString(entry.name) ??
      asNonEmptyString(entry.title) ??
      asNonEmptyString(entry.label) ??
      id;
    const amountRaw = entry.unit_amount ?? entry.amount;
    const unitAmount =
      typeof amountRaw === 'number' && Number.isFinite(amountRaw) && amountRaw >= 0
        ? amountRaw
        : null;
    items.push({
      id,
      name,
      description: asNonEmptyString(entry.description) ?? asNonEmptyString(entry.summary),
      kind: asNonEmptyString(entry.kind) ?? asNonEmptyString(entry.type),
      accessModel: asNonEmptyString(entry.access_model),
      currency: asNonEmptyString(entry.currency)?.toUpperCase() ?? null,
      unitAmount,
      interval: asNonEmptyString(entry.interval) ?? asNonEmptyString(entry.billing_interval),
      status: asNonEmptyString(entry.status),
      appId: asNonEmptyString(entry.app_id),
      priceCode: asNonEmptyString(entry.price_code),
    });
  }
  return { items };
}

export function parseOrdersResponse(payload: unknown): OrdersResponse | null {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return null;
  const items: OrderItem[] = [];
  for (const entry of payload.items) {
    if (!isRecord(entry)) continue;
    const orderId = asNonEmptyString(entry.order_id);
    const priceCode = asNonEmptyString(entry.price_code);
    const currency = asNonEmptyString(entry.currency)?.toUpperCase() ?? null;
    const status = asNonEmptyString(entry.status);
    const quantity = entry.quantity;
    const unitAmount = entry.unit_amount;
    if (
      !orderId ||
      !priceCode ||
      !currency ||
      !status ||
      typeof quantity !== 'number' ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      typeof unitAmount !== 'number' ||
      !Number.isFinite(unitAmount) ||
      unitAmount < 0
    ) {
      continue;
    }
    items.push({
      order_id: orderId,
      price_code: priceCode,
      quantity,
      currency,
      unit_amount: unitAmount,
      status,
      created_at: normalizeTimestamp(entry.created_at),
    });
  }
  return { items };
}

function parseQuotaWindow(value: unknown): QuotaWindow | null {
  if (!isRecord(value)) return null;
  const pct = value.remaining_percent;
  if (typeof pct !== 'number' || !Number.isInteger(pct) || pct < 0 || pct > 100) return null;
  const resets = value.resets_at;
  if (resets !== null && resets !== undefined) {
    if (typeof resets !== 'string' || !Number.isFinite(Date.parse(resets))) return null;
  }
  return {
    remaining_percent: pct,
    resets_at: typeof resets === 'string' ? resets : null,
  };
}

export function parseUsageResponse(payload: unknown): UsageSummary | null {
  if (!isRecord(payload)) return null;
  const session = parseQuotaWindow(payload.session);
  const weekly = parseQuotaWindow(payload.weekly);
  const extra = isRecord(payload.extra_credits) ? payload.extra_credits.available : undefined;
  if (!session || !weekly || !isQuantity(extra) || typeof payload.allow_extra_usage !== 'boolean') {
    return null;
  }
  const usage: UsageSummary = {
    session,
    weekly,
    extra_credits: { available: extra },
    allow_extra_usage: payload.allow_extra_usage,
  };
  if (isRecord(payload.storage)) {
    const used = payload.storage.used_bytes;
    const limit = payload.storage.limit_bytes;
    if (isQuantity(used) && isQuantity(limit)) {
      usage.storage = { used_bytes: used, limit_bytes: limit };
    }
  }
  if (isRecord(payload.reset_cards) && typeof payload.reset_cards.available === 'number' && isQuantity(payload.reset_cards.available)) {
    usage.reset_cards = { available: payload.reset_cards.available };
  }
  if (Array.isArray(payload.meters)) {
    const meters: Array<{ meter_code: string; available: number | string }> = [];
    for (const item of payload.meters) {
      if (isRecord(item) && typeof item.meter_code === 'string' && isQuantity(item.available)) {
        meters.push({ meter_code: item.meter_code, available: item.available });
      }
    }
    if (meters.length > 0) usage.meters = meters;
  }
  return usage;
}

export function parseEntitlementsResponse(payload: unknown): EntitlementsResponse | null {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return null;
  const items: EntitlementItem[] = [];
  for (let i = 0; i < payload.items.length; i += 1) {
    const entry = payload.items[i];
    if (!isRecord(entry)) continue;
    const appId = asNonEmptyString(entry.app_id);
    if (!appId || typeof entry.access !== 'boolean') continue;
    const id = asNonEmptyString(entry.entitlement_id) ?? asNonEmptyString(entry.id) ?? `${appId}-${i + 1}`;
    const validUntil = normalizeTimestamp(entry.valid_until);
    items.push({
      id,
      app_id: appId,
      app_name: asNonEmptyString(entry.app_name) ?? asNonEmptyString(entry.label),
      access: entry.access,
      access_model: asNonEmptyString(entry.access_model),
      source: asNonEmptyString(entry.source),
      permanent: typeof entry.permanent === 'boolean'
        ? entry.permanent
        : entry.permanent === 1
          ? true
          : entry.permanent === 0
            ? false
            : null,
      valid_until: validUntil,
      status: asNonEmptyString(entry.status),
    });
  }
  return { items };
}

function normalizeCategory(raw: unknown): NotificationCategory {
  const value = asNonEmptyString(raw)?.toLowerCase().replace(/[\s-]+/g, '_');
  switch (value) {
    case 'security':
      return 'security';
    case 'billing':
      return 'billing';
    case 'usage':
      return 'usage';
    case 'storage':
      return 'storage';
    case 'app_updates':
    case 'app_update':
    case 'apps':
      return 'app_updates';
    case 'system':
      return 'system';
    default:
      return 'other';
  }
}

export function parseNotificationsResponse(payload: unknown): NotificationsResponse | null {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return null;
  const items: NotificationItem[] = [];
  for (let i = 0; i < payload.items.length; i += 1) {
    const entry = payload.items[i];
    if (!isRecord(entry)) continue;
    const id = asNonEmptyString(entry.id) ?? asNonEmptyString(entry.notification_id) ?? `notif-${i + 1}`;
    const title = asNonEmptyString(entry.title) ?? asNonEmptyString(entry.subject) ?? 'Notification';
    const read =
      typeof entry.read === 'boolean'
        ? entry.read
        : entry.read_at !== undefined && entry.read_at !== null;
    const important =
      entry.important === true ||
      asNonEmptyString(entry.priority)?.toLowerCase() === 'high' ||
      asNonEmptyString(entry.severity)?.toLowerCase() === 'critical';
    items.push({
      id,
      category: normalizeCategory(entry.category ?? entry.type),
      title,
      body: asNonEmptyString(entry.body) ?? asNonEmptyString(entry.message) ?? asNonEmptyString(entry.summary),
      important,
      read,
      created_at: asNonEmptyString(entry.created_at) ?? asNonEmptyString(entry.timestamp),
      action_url: sanitizeActionUrl(entry.action_url ?? entry.url),
      source: asNonEmptyString(entry.source),
    });
  }
  const explicitUnread =
    typeof payload.unread_count === 'number' && Number.isSafeInteger(payload.unread_count) && payload.unread_count >= 0
      ? payload.unread_count
      : items.filter((item) => !item.read).length;
  return {
    items,
    unread_count: explicitUnread,
  };
}

const PREF_LABELS: Record<string, { label: string; group: NotificationPreferenceRow['group'] }> = {
  in_app_enabled: { label: 'In-app notifications', group: 'channels' },
  email_enabled: { label: 'Email notifications', group: 'channels' },
  web_push_enabled: { label: 'Browser push notifications', group: 'channels' },
  browser_push_enabled: { label: 'Browser push notifications', group: 'channels' },
  session_usage_alerts: { label: '5-hour session usage alerts', group: 'usage_alerts' },
  weekly_usage_alerts: { label: '7-day weekly usage alerts', group: 'usage_alerts' },
  extra_credits_alerts: { label: 'Extra AI Credits low-balance alerts', group: 'usage_alerts' },
  storage_alerts: { label: 'Storage capacity alerts', group: 'usage_alerts' },
  usage_thresholds: { label: 'Usage alert thresholds', group: 'usage_alerts' },
  alert_frequency: { label: 'Alert frequency', group: 'usage_alerts' },
  new_app_releases: { label: 'New app release announcements', group: 'subscriptions' },
  app_subscriptions: { label: 'Subscribed apps', group: 'subscriptions' },
};

function formatPreferenceValue(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'Enabled' : 'Disabled';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None configured';
    return value.map((item) => String(item)).join(', ');
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `${humanizeKey(k)}: ${formatPreferenceValue(v)}`);
    return entries.length > 0 ? entries.join(' · ') : 'Not configured';
  }
  return 'Not set';
}

function humanizeKey(key: string): string {
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function parseNotificationPreferencesResponse(payload: unknown): NotificationPreferencesResponse | null {
  if (!isRecord(payload)) return null;
  const source = isRecord(payload.preferences) ? payload.preferences : payload;
  const entries = Object.entries(source).filter(([, value]) => value !== undefined);
  const rows: NotificationPreferenceRow[] = entries.map(([key, value]) => {
    const known = PREF_LABELS[key];
    return {
      key,
      label: known ? known.label : humanizeKey(key),
      value: formatPreferenceValue(value),
      group: known ? known.group : 'other',
    };
  });
  return { rows, rawKeysCount: entries.length };
}

function extractErrorMeta(body: unknown, headers: Headers) {
  const record = isRecord(body) ? body : null;
  const code = asNonEmptyString(record?.code) ?? undefined;
  const detail = asSafeDetail(record?.message) ?? asSafeDetail(record?.error) ?? undefined;
  const requestId =
    asNonEmptyString(record?.request_id) ??
    asNonEmptyString(headers.get('x-request-id')) ??
    undefined;
  const retryAfter = asNonEmptyString(headers.get('retry-after')) ?? undefined;
  return { code, detail, requestId, retryAfter };
}

export function classifyHttpFailure<T>(
  status: number,
  body: unknown,
  headers: Headers,
  endpoint: string,
): ResourceState<T> {
  const { code, detail, requestId, retryAfter } = extractErrorMeta(body, headers);

  if (status === 401) {
    return {
      kind: 'unauthenticated',
      status: 401,
      code,
      requestId,
      message: detail ?? 'Sign in with your Aryuki account to view this billing data.',
    };
  }

  if (status === 403) {
    return {
      kind: 'forbidden',
      status: 403,
      code,
      requestId,
      message:
        detail ??
        'Access was denied by the billing service. Commercial features may be disabled or unavailable for this session.',
    };
  }

  if (status === 404 || status === 405 || status === 501) {
    return {
      kind: 'not_enabled',
      status,
      code,
      requestId,
      message: detail ?? `The ${endpoint} route is not enabled on this deployment yet.`,
    };
  }

  if (status === 502 || status === 503 || status === 504) {
    return {
      kind: 'unavailable',
      status,
      code,
      requestId,
      retryAfter,
      message:
        detail ??
        'This billing service endpoint is temporarily unavailable or disabled. Try again shortly.',
    };
  }

  return {
    kind: 'error',
    status,
    code,
    requestId,
    message: detail ?? `Unexpected response (HTTP ${status}) from ${endpoint}.`,
  };
}

export async function fetchResource<T>(
  endpoint: string,
  parser: (payload: unknown) => T | null,
  fetcher: typeof fetch = fetch,
  timeoutMs = 10_000,
): Promise<ResourceState<T>> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(endpoint, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'manual',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      return {
        kind: 'unauthenticated',
        status: 401,
        code: 'redirect_required',
        message: 'Authentication is required before this endpoint can return account data.',
      };
    }

    const contentType = response.headers.get('content-type') ?? '';
    const isJson = contentType.toLowerCase().includes('application/json');
    const parsedBody: unknown = isJson ? await response.json().catch(() => null) : null;

    if (!response.ok) {
      return classifyHttpFailure<T>(response.status, parsedBody, response.headers, endpoint);
    }

    if (!isJson || parsedBody === null) {
      return {
        kind: 'error',
        status: response.status,
        code: 'invalid_content_type',
        message: `${endpoint} returned a non-JSON response.`,
      };
    }

    const parsed = parser(parsedBody);
    if (!parsed) {
      return {
        kind: 'error',
        status: response.status,
        code: 'invalid_response_schema',
        message: `${endpoint} returned JSON that does not match the expected Billing API contract.`,
      };
    }

    return {
      kind: 'ready',
      data: parsed,
      fetchedAt: new Date().toISOString(),
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return {
        kind: 'unavailable',
        status: 504,
        code: 'request_timeout',
        message: `Request to ${endpoint} timed out before the server responded.`,
      };
    }
    return {
      kind: 'error',
      code: 'network_error',
      message: `Could not reach ${endpoint}. Check your connection or local Worker status.`,
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function logoutSession(
  fetcher: typeof fetch = fetch,
  timeoutMs = 10_000,
): Promise<LogoutResult> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(BILLING_AUTH_ENDPOINTS.logout, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'manual',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (response.status === 204) {
      return { kind: 'ok' };
    }

    const contentType = response.headers.get('content-type') ?? '';
    const isJson = contentType.toLowerCase().includes('application/json');
    const parsedBody: unknown = isJson ? await response.json().catch(() => null) : null;
    const { code, detail, requestId } = extractErrorMeta(parsedBody, response.headers);

    if (response.status === 403) {
      return {
        kind: 'error',
        status: 403,
        code,
        requestId,
        message: detail ?? 'Sign-out was rejected by the origin security check (HTTP 403). Reload and try again.',
      };
    }

    if (response.status === 404 || response.status === 405 || response.status === 501) {
      return {
        kind: 'error',
        status: response.status,
        code,
        requestId,
        message: detail ?? 'POST /auth/logout is not enabled on this deployment yet.',
      };
    }

    return {
      kind: 'error',
      status: response.status,
      code,
      requestId,
      message: detail ?? `Sign-out did not complete cleanly (HTTP ${response.status}).`,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return {
        kind: 'error',
        status: 504,
        code: 'request_timeout',
        message: 'Sign-out request timed out before the server responded.',
      };
    }
    return {
      kind: 'error',
      code: 'network_error',
      message: 'Could not reach /auth/logout. Check your connection and try again.',
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function createCheckoutSession(
  request: CheckoutSessionRequest,
  fetcher: typeof fetch = fetch,
  timeoutMs = 15_000,
): Promise<CheckoutSessionResult> {
  const priceCode = asNonEmptyString(request.price_code);
  const operationId = asNonEmptyString(request.operation_id);
  const quantity = request.quantity;

  if (!priceCode || !operationId || !Number.isSafeInteger(quantity) || quantity < 1) {
    return {
      kind: 'error',
      code: 'invalid_checkout_request',
      operationId: operationId ?? '',
      message: 'Checkout requires a valid price_code, positive integer quantity, and operation_id.',
    };
  }

  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(BILLING_ENDPOINTS.checkoutSession, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Idempotency-Key': operationId,
      },
      body: JSON.stringify({
        price_code: priceCode,
        quantity,
        operation_id: operationId,
      }),
      signal: controller.signal,
    });

    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      return {
        kind: 'unauthenticated',
        status: 401,
        code: 'redirect_required',
        operationId,
        message: 'Your session is not signed in. Sign in with Aryuki Account and retry checkout.',
      };
    }

    const contentType = response.headers.get('content-type') ?? '';
    const isJson = contentType.toLowerCase().includes('application/json');
    const parsedBody: unknown = isJson ? await response.json().catch(() => null) : null;

    if (!response.ok) {
      const { code, detail, requestId, retryAfter } = extractErrorMeta(parsedBody, response.headers);

      if (response.status === 401) {
        return {
          kind: 'unauthenticated',
          status: 401,
          code,
          requestId,
          operationId,
          message: detail ?? 'Your billing session has expired or is missing. Sign in to continue checkout.',
        };
      }

      if (response.status === 403) {
        return {
          kind: 'forbidden',
          status: 403,
          code,
          requestId,
          operationId,
          message:
            detail ??
            'Checkout is currently forbidden (HTTP 403). Commercial purchases may be disabled on this Billing Worker or restricted for this session.',
        };
      }

      if (response.status === 409) {
        return {
          kind: 'conflict',
          status: 409,
          code,
          requestId,
          operationId,
          message:
            detail ??
            'Checkout conflict (HTTP 409). An operation with this key or order state already exists; retrying will keep the original operation ID.',
        };
      }

      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return {
          kind: 'not_enabled',
          status: response.status,
          code,
          requestId,
          operationId,
          message: detail ?? 'POST /v1/checkout/session is not enabled on this deployment yet.',
        };
      }

      if (response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504) {
        return {
          kind: 'unavailable',
          status: response.status,
          code,
          requestId,
          retryAfter,
          operationId,
          message:
            detail ??
            (response.status === 429
              ? 'Too many checkout requests. Wait briefly and retry with the same operation ID.'
              : 'Checkout is temporarily unavailable or disabled on the Billing Worker (HTTP ' +
                response.status +
                '). Retry shortly with the same operation ID.'),
        };
      }

      return {
        kind: 'error',
        status: response.status,
        code,
        requestId,
        retryAfter,
        operationId,
        message: detail ?? `Checkout request failed with HTTP ${response.status}.`,
      };
    }

    if (!isJson || !isRecord(parsedBody)) {
      return {
        kind: 'error',
        status: response.status,
        code: 'invalid_content_type',
        operationId,
        message: 'POST /v1/checkout/session returned a non-JSON response.',
      };
    }

    const orderId = asNonEmptyString(parsedBody.order_id);
    const rawUrl = asNonEmptyString(parsedBody.url);
    if (!orderId || !rawUrl) {
      return {
        kind: 'error',
        status: response.status,
        code: 'invalid_response_schema',
        operationId,
        message: 'Checkout response did not include both order_id and url.',
      };
    }

    const trustedUrl = validateStripeCheckoutUrl(rawUrl);
    if (!trustedUrl) {
      return {
        kind: 'untrusted_redirect',
        status: 200,
        orderId,
        operationId,
        message:
          'Redirect blocked: the server returned a checkout URL outside https://checkout.stripe.com/.',
      };
    }

    return {
      kind: 'ready',
      data: {
        order_id: orderId,
        url: trustedUrl,
      },
      operationId,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return {
        kind: 'unavailable',
        status: 504,
        code: 'request_timeout',
        operationId,
        message:
          'Checkout creation timed out before the server responded. Retry safely using the same operation ID.',
      };
    }
    return {
      kind: 'error',
      code: 'network_error',
      operationId,
      message:
        'Could not reach /v1/checkout/session. Retry safely using the same operation ID once reconnected.',
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export type OrderStatusTone = 'success' | 'warning' | 'danger' | 'neutral';

export function classifyOrderStatusTone(status: string): OrderStatusTone {
  const normalized = status.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['paid', 'fulfilled', 'succeeded', 'active'].includes(normalized)) {
    return 'success';
  }
  if (
    [
      'pending',
      'open',
      'created',
      'checkout_created',
      'checkout_open',
      'dispatching',
      'complete',
      'review',
      'manual_review',
      'held',
      'unknown',
      'processing',
      'requires_payment',
      'unpaid',
    ].includes(normalized)
  ) {
    return 'warning';
  }
  if (
    [
      'failed',
      'expired',
      'canceled',
      'cancelled',
      'refunded',
      'disputed',
      'void',
      'revoked',
    ].includes(normalized)
  ) {
    return 'danger';
  }
  return 'neutral';
}

export function formatOrderStatus(status: string): string {
  return status
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return 'Not scheduled';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(parsed);
}

export function formatMoney(unitAmount: number | null, currency: string | null): string | null {
  if (unitAmount === null || !currency) return null;
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      minimumFractionDigits: unitAmount % 100 === 0 ? 0 : 2,
    }).format(unitAmount / 100);
  } catch {
    return `${(unitAmount / 100).toFixed(2)} ${currency}`;
  }
}

export function formatBytes(value: number | string): string {
  const num = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(num) || num < 0) return String(value);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let current = num;
  let idx = 0;
  while (current >= 1024 && idx < units.length - 1) {
    current /= 1024;
    idx += 1;
  }
  return `${idx === 0 ? current : current.toFixed(current >= 100 ? 0 : 1)} ${units[idx]}`;
}
