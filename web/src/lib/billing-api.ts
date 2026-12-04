import type {
  CatalogItem,
  CatalogResponse,
  EntitlementItem,
  EntitlementsResponse,
  NotificationCategory,
  NotificationItem,
  NotificationPreferenceRow,
  NotificationPreferencesResponse,
  NotificationsResponse,
  QuotaWindow,
  ResourceState,
  UsageSummary,
} from './api-types';

export const ACCOUNT_LOGIN_URL = 'https://accounts.aryuki.com/login';

export const BILLING_ENDPOINTS = {
  catalog: '/v1/catalog',
  usage: '/v1/me/usage',
  entitlements: '/v1/me/entitlements',
  notifications: '/v1/me/notifications',
  notificationPreferences: '/v1/me/notification-preferences',
} as const;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isQuantity(value: unknown): value is number | string {
  return (
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ||
    (typeof value === 'string' && /^\d+$/.test(value))
  );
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
    const validUntil =
      typeof entry.valid_until === 'string'
        ? entry.valid_until
        : typeof entry.valid_until === 'number' && Number.isFinite(entry.valid_until)
          ? new Date(entry.valid_until > 1e12 ? entry.valid_until : entry.valid_until * 1000).toISOString()
          : null;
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

export function classifyHttpFailure<T>(
  status: number,
  body: unknown,
  headers: Headers,
  endpoint: string,
): ResourceState<T> {
  const record = isRecord(body) ? body : null;
  const code = asNonEmptyString(record?.code) ?? undefined;
  const requestId =
    asNonEmptyString(record?.request_id) ??
    asNonEmptyString(headers.get('x-request-id')) ??
    undefined;
  const retryAfter = asNonEmptyString(headers.get('retry-after')) ?? undefined;

  if (status === 401 || status === 403) {
    return {
      kind: 'unauthenticated',
      status,
      code,
      requestId,
      message:
        status === 401
          ? 'Sign in with your Aryuki account to view this account data.'
          : 'Your current session does not have permission to access this resource.',
    };
  }

  if (status === 404 || status === 405 || status === 501) {
    return {
      kind: 'not_enabled',
      status,
      code,
      requestId,
      message: `The ${endpoint} route is not enabled on this deployment yet.`,
    };
  }

  if (status === 502 || status === 503 || status === 504) {
    return {
      kind: 'unavailable',
      status,
      code,
      requestId,
      retryAfter,
      message: 'This billing service endpoint is temporarily unavailable. Try again shortly.',
    };
  }

  return {
    kind: 'error',
    status,
    code,
    requestId,
    message: `Unexpected response (HTTP ${status}) from ${endpoint}.`,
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
      credentials: 'include',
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
