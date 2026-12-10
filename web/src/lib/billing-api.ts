import type {
  AdminCatalogProduct,
  AdminCatalogProductsResponse,
  AdminCatalogSaveResult,
  AppRoute,
  CatalogItem,
  CatalogMediaUploadResult,
  CatalogPresentation,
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
  ProductDetailResponse,
  QuotaWindow,
  ResourceState,
  SessionResponse,
  UsageSummary,
  ImageRatio,
  StartedCheckout,
  StartedCheckoutAction,
} from './api-types';

// Same values as IMAGE_RATIOS in api-types (kept here so this module imports types only).
const IMAGE_RATIOS = ['1:1', '4:3', '3:2', '16:9', '21:9', '9:16'] as const;

export const ACCOUNT_LOGIN_URL = 'https://accounts.aryuki.com/login';

export const BILLING_AUTH_ENDPOINTS = {
  login: '/auth/login',
  logout: '/auth/logout',
} as const;

export const BILLING_LOGIN_URL = '/user';
export const ADMIN_CATALOG_PATH = '/admin/catalog';
export const ADMIN_STORAGE_PATH = '/admin/storage';

export const BILLING_ENDPOINTS = {
  session: '/v1/me/session',
  catalog: '/v1/catalog',
  orders: '/v1/me/orders',
  checkoutSession: '/v1/checkout/session',
  usage: '/v1/me/usage',
  entitlements: '/v1/me/entitlements',
  notifications: '/v1/me/notifications',
  notificationPreferences: '/v1/me/notification-preferences',
  adminCatalogProducts: '/v1/admin/catalog/products',
  adminCatalogMedia: '/v1/admin/catalog/media',
} as const;

export const CATALOG_MEDIA_MAX_BYTES = 3 * 1024 * 1024;

export const ALLOWED_CATALOG_IMAGE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

export const CATALOG_LIMITS = {
  listingTitle: 120,
  listingSummary: 320,
  listingBadge: 40,
  listingPositionMin: -100_000,
  listingPositionMax: 100_000,
  detailTitle: 160,
  detailSummary: 640,
  detailBody: 12_000,
  detailFeature: 240,
  detailFeaturesMax: 16,
  detailImagesMax: 8,
} as const;

const CATALOG_PRODUCT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CATALOG_MEDIA_PATH_PATTERN = /^\/catalog-media\/[A-Za-z0-9._-]+\.(?:png|jpe?g|webp|gif)$/i;
const FORBIDDEN_CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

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
  const view = {billing:'',orders:'transactions',usage:'usage',entitlements:'apps',notifications:'notifications'}[section];
  return view ? '/user?view='+view : BILLING_LOGIN_URL;
}

export function buildLoginUrlForPath(returnPath: string): string {
  const raw = asNonEmptyString(returnPath);
  if (
    !raw ||
    !raw.startsWith('/') ||
    raw.startsWith('//') ||
    raw.includes('\\') ||
    FORBIDDEN_CONTROL_CHARS.test(raw)
  ) {
    return BILLING_LOGIN_URL;
  }
  return `${BILLING_AUTH_ENDPOINTS.login}?return_to=${encodeURIComponent(raw)}`;
}

export function isValidProductId(value: unknown): value is string {
  return typeof value === 'string' && CATALOG_PRODUCT_ID_PATTERN.test(value);
}

export function buildProductPath(productId: string): string {
  return `/products/${encodeURIComponent(productId)}`;
}

export function buildProductDetailEndpoint(productId: string): string {
  return `/v1/catalog/products/${encodeURIComponent(productId)}`;
}

export function buildAdminCatalogProductEndpoint(productId: string): string {
  return `${BILLING_ENDPOINTS.adminCatalogProducts}/${encodeURIComponent(productId)}`;
}

export function sanitizeCatalogMediaUrl(value: unknown): string | null {
  const raw = asNonEmptyString(value);
  if (!raw) return null;
  if (raw.includes('..') || raw.includes('\\') || FORBIDDEN_CONTROL_CHARS.test(raw)) {
    return null;
  }
  if (!CATALOG_MEDIA_PATH_PATTERN.test(raw)) return null;
  return raw;
}

export function parseAppRoute(pathname: string, hash: string): AppRoute {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  if (normalizedPath === ADMIN_CATALOG_PATH) {
    return { kind: 'admin_catalog' };
  }
  if (normalizedPath === ADMIN_STORAGE_PATH) return { kind: 'admin_storage' };
  if (normalizedPath.startsWith('/products/')) {
    const rawSegment = normalizedPath.slice('/products/'.length);
    if (rawSegment && !rawSegment.includes('/')) {
      try {
        const decoded = decodeURIComponent(rawSegment);
        if (isValidProductId(decoded)) {
          return { kind: 'product', productId: decoded };
        }
      } catch {
        // Fall through to default section on malformed percent-encoding
      }
    }
  }
  const cleanedHash = hash.replace(/^#\/?/, '').trim().toLowerCase();
  if (cleanedHash === 'transactions') {
    return { kind: 'section', section: 'orders' };
  }
  if (
    cleanedHash === 'billing' ||
    cleanedHash === 'orders' ||
    cleanedHash === 'usage' ||
    cleanedHash === 'entitlements' ||
    cleanedHash === 'notifications'
  ) {
    return { kind: 'section', section: cleanedHash };
  }
  return { kind: 'section', section: 'billing' };
}

/** A stored aspect ratio, or the 16:9 default for older content and unknown values. */
export function imageRatio(value: unknown): ImageRatio {
  return typeof value === 'string' && (IMAGE_RATIOS as readonly string[]).includes(value) ? (value as ImageRatio) : '16:9';
}

export function splitPlainTextParagraphs(body: string | null | undefined): string[] {
  if (typeof body !== 'string') return [];
  const trimmed = body.trim();
  if (!trimmed) return [];
  return trimmed
    .split(/\r?\n\s*\r?\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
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
    catalog_admin: payload.catalog_admin === true,
    ...(typeof payload.workspace==='string' && /^(?:\/dash|\/user\/[A-Za-z0-9_-]{1,100})$/.test(payload.workspace)?{workspace:payload.workspace}:{}),
    ...(payload.principal_kind==='admin' || payload.principal_kind==='user'?{principal_kind:payload.principal_kind}:{}),
    ...(Array.isArray(payload.admin_scopes)?{admin_scopes:payload.admin_scopes.filter((value):value is string=>typeof value==='string')}:{}),
    ...(payload.storage_admin === true ? { storage_admin: true as const } : {}),
    ...(payload.portal_available === true ? { portal_available: true } : {}),
  };
}

function parseCatalogItem(entry: unknown, index: number): CatalogItem | null {
  if (!isRecord(entry)) return null;
  const rawProductId = asNonEmptyString(entry.product_id);
  const productId = rawProductId && isValidProductId(rawProductId) ? rawProductId : null;
  const id =
    asNonEmptyString(entry.id) ??
    productId ??
    asNonEmptyString(entry.price_code) ??
    `item-${index + 1}`;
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
  return {
    id,
    productId,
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
    listingImageUrl: sanitizeCatalogMediaUrl(entry.listing_image_url),
    listingImageRatio: imageRatio(entry.listing_image_ratio),
    listingBadge: asNonEmptyString(entry.listing_badge),
    detailAvailable: entry.detail_available === true,
    includes: Array.isArray(entry.includes) ? (entry.includes.filter((part: unknown) => isRecord(part) && typeof part.kind === 'string') as CatalogItem['includes']) : null,
    planGroup: entry.plan_group === 'ai' || entry.plan_group === 'storage' || entry.plan_group === 'app' ? entry.plan_group : null,
  };
}

function parseTopupOffer(value: unknown): import('./api-types').TopupOffer | null {
  if (!isRecord(value)) return null;
  const { currency, min, max, units_per_hkd: rate, validity_days: days } = value as Record<string, unknown>;
  const whole = (n: unknown) => Number.isSafeInteger(n) && (n as number) > 0;
  if (typeof currency !== 'string' || !whole(min) || !whole(max) || !whole(rate) || !whole(days) || (min as number) > (max as number)) return null;
  return { currency, min: min as number, max: max as number, unitsPerHkd: rate as number, validityDays: days as number };
}

export function parseCatalogResponse(payload: unknown): CatalogResponse | null {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return null;
  const items: CatalogItem[] = [];
  for (let i = 0; i < payload.items.length; i += 1) {
    const parsed = parseCatalogItem(payload.items[i], i);
    if (parsed) items.push(parsed);
  }
  return { items, topup: parseTopupOffer(payload.topup) };
}

export function parseProductDetailResponse(payload: unknown): ProductDetailResponse | null {
  if (!isRecord(payload)) return null;
  const rawProductId = asNonEmptyString(payload.product_id);
  const title = asNonEmptyString(payload.title);
  if (
    !rawProductId ||
    !isValidProductId(rawProductId) ||
    !title ||
    !Array.isArray(payload.images) ||
    !Array.isArray(payload.features) ||
    !Array.isArray(payload.offers)
  ) {
    return null;
  }

  const images: string[] = [];
  for (const img of payload.images) {
    const safeUrl = sanitizeCatalogMediaUrl(img);
    if (safeUrl) images.push(safeUrl);
  }

  const features: string[] = [];
  for (const feat of payload.features) {
    const cleaned = asNonEmptyString(feat);
    if (cleaned) features.push(cleaned);
  }

  const offers: CatalogItem[] = [];
  for (let i = 0; i < payload.offers.length; i += 1) {
    const parsed = parseCatalogItem(payload.offers[i], i);
    if (parsed) {
      offers.push({
        ...parsed,
        productId: parsed.productId ?? rawProductId,
      });
    }
  }

  const rawBody = typeof payload.body === 'string' ? payload.body.trim() : '';
  const ratios = Array.isArray(payload.image_ratios) ? payload.image_ratios : [];

  return {
    product_id: rawProductId,
    title,
    summary: asNonEmptyString(payload.summary),
    body: rawBody.length > 0 ? rawBody : null,
    images,
    imageRatios: images.map((_, index) => imageRatio(ratios[index])),
    features,
    offers,
  };
}

export function parseCatalogPresentation(payload: unknown): CatalogPresentation | null {
  if (!isRecord(payload)) return null;
  const revision = payload.revision;
  const listing = payload.listing;
  const detail = payload.detail;
  if (
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    !isRecord(listing) ||
    !isRecord(detail) ||
    typeof listing.visible !== 'boolean' ||
    typeof detail.visible !== 'boolean' ||
    typeof listing.position !== 'number' ||
    !Number.isInteger(listing.position) ||
    !Array.isArray(detail.images) ||
    !Array.isArray(detail.features)
  ) {
    return null;
  }

  const rawImageUrl = typeof listing.image_url === 'string' ? listing.image_url.trim() : '';
  const safeListingImageUrl = rawImageUrl ? (sanitizeCatalogMediaUrl(rawImageUrl) ?? '') : '';

  const detailImages: string[] = [];
  const detailRatios: ImageRatio[] = [];
  const rawRatios = Array.isArray(detail.image_ratios) ? detail.image_ratios : [];
  detail.images.forEach((img, index) => {
    const safeUrl = sanitizeCatalogMediaUrl(img);
    if (safeUrl) { detailImages.push(safeUrl); detailRatios.push(imageRatio(rawRatios[index])); }
  });

  const detailFeatures: string[] = [];
  for (const feat of detail.features) {
    const cleaned = asNonEmptyString(feat);
    if (cleaned) detailFeatures.push(cleaned);
  }

  return {
    revision,
    listing: {
      visible: listing.visible,
      title: typeof listing.title === 'string' ? listing.title : '',
      summary: typeof listing.summary === 'string' ? listing.summary : '',
      image_url: safeListingImageUrl,
      image_ratio: imageRatio(listing.image_ratio),
      badge: typeof listing.badge === 'string' ? listing.badge : '',
      position: listing.position,
    },
    detail: {
      visible: detail.visible,
      title: typeof detail.title === 'string' ? detail.title : '',
      summary: typeof detail.summary === 'string' ? detail.summary : '',
      body: typeof detail.body === 'string' ? detail.body : '',
      images: detailImages,
      image_ratios: detailRatios,
      features: detailFeatures,
    },
  };
}

export function parseAdminCatalogProductsResponse(
  payload: unknown,
): AdminCatalogProductsResponse | null {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return null;
  const items: AdminCatalogProduct[] = [];
  for (const entry of payload.items) {
    if (!isRecord(entry)) continue;
    const productId = asNonEmptyString(entry.product_id);
    const name = asNonEmptyString(entry.name);
    const state = asNonEmptyString(entry.state);
    const presentation = parseCatalogPresentation(entry.presentation);
    if (!productId || !isValidProductId(productId) || !name || !state || !presentation) {
      continue;
    }
    items.push({
      product_id: productId,
      name,
      state,
      presentation,
    });
  }
  return { items };
}

export function validateCatalogPresentationDraft(draft: CatalogPresentation): string[] {
  const errors: string[] = [];

  if (!Number.isSafeInteger(draft.revision) || draft.revision < 0) {
    errors.push('Presentation revision must be a non-negative integer.');
  }

  if (
    typeof draft.listing.position !== 'number' ||
    !Number.isInteger(draft.listing.position) ||
    draft.listing.position < CATALOG_LIMITS.listingPositionMin ||
    draft.listing.position > CATALOG_LIMITS.listingPositionMax
  ) {
    errors.push(
      `Listing position must be an integer between ${CATALOG_LIMITS.listingPositionMin} and ${CATALOG_LIMITS.listingPositionMax}.`,
    );
  }

  const checkText = (label: string, value: string, maxLen: number) => {
    if (value.length > maxLen) {
      errors.push(`${label} must be at most ${maxLen} characters.`);
    }
    if (FORBIDDEN_CONTROL_CHARS.test(value)) {
      errors.push(`${label} contains unsupported control characters.`);
    }
  };

  checkText('Listing title', draft.listing.title, CATALOG_LIMITS.listingTitle);
  checkText('Listing summary', draft.listing.summary, CATALOG_LIMITS.listingSummary);
  checkText('Listing badge', draft.listing.badge, CATALOG_LIMITS.listingBadge);
  checkText('Detail title', draft.detail.title, CATALOG_LIMITS.detailTitle);
  checkText('Detail summary', draft.detail.summary, CATALOG_LIMITS.detailSummary);
  checkText('Detail body', draft.detail.body, CATALOG_LIMITS.detailBody);

  const listingImg = draft.listing.image_url.trim();
  if (listingImg !== '' && !sanitizeCatalogMediaUrl(listingImg)) {
    errors.push(
      'Listing image URL must be a same-origin /catalog-media/ path ending in .png, .jpg, .jpeg, .webp, or .gif.',
    );
  }

  if (draft.detail.images.length > CATALOG_LIMITS.detailImagesMax) {
    errors.push(`Detail images can include at most ${CATALOG_LIMITS.detailImagesMax} items.`);
  }
  draft.detail.images.forEach((rawUrl, index) => {
    const trimmed = rawUrl.trim();
    if (trimmed !== '' && !sanitizeCatalogMediaUrl(trimmed)) {
      errors.push(
        `Detail image #${index + 1} must be a same-origin /catalog-media/ path ending in .png, .jpg, .jpeg, .webp, or .gif.`,
      );
    }
  });

  if (draft.detail.features.length > CATALOG_LIMITS.detailFeaturesMax) {
    errors.push(`Detail features can include at most ${CATALOG_LIMITS.detailFeaturesMax} items.`);
  }
  draft.detail.features.forEach((feature, index) => {
    checkText(`Feature #${index + 1}`, feature, CATALOG_LIMITS.detailFeature);
  });

  return errors;
}

export function normalizePresentationForSave(draft: CatalogPresentation): CatalogPresentation {
  return {
    revision: draft.revision,
    listing: {
      visible: Boolean(draft.listing.visible),
      title: draft.listing.title.trim(),
      summary: draft.listing.summary.trim(),
      image_url: draft.listing.image_url.trim(),
      image_ratio: draft.listing.image_ratio,
      badge: draft.listing.badge.trim(),
      position: Math.trunc(draft.listing.position),
    },
    detail: {
      visible: Boolean(draft.detail.visible),
      title: draft.detail.title.trim(),
      summary: draft.detail.summary.trim(),
      body: draft.detail.body.trim(),
      images: draft.detail.images.map((item) => item.trim()).filter((item) => item.length > 0),
      image_ratios: draft.detail.images.map((item, index) => ({ item: item.trim(), ratio: draft.detail.image_ratios[index] ?? '16:9' })).filter((entry) => entry.item.length > 0).map((entry) => entry.ratio),
      features: draft.detail.features.map((item) => item.trim()).filter((item) => item.length > 0),
    },
  };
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
    // Older responses omit the flag; treat their windows as part of the plan.
    included: typeof value.included === 'boolean' ? value.included : true,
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
  // Kept for callers; endpoint paths are no longer shown to users.
  _endpoint: string,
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
        'You do not have access to this information.',
    };
  }

  if (status === 404 || status === 405 || status === 501) {
    return {
      kind: 'not_enabled',
      status,
      code,
      requestId,
      message: detail ?? 'This feature is not available yet.',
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
        'This information is temporarily unavailable. Please try again shortly.',
    };
  }

  return {
    kind: 'error',
    status,
    code,
    requestId,
    message: detail ?? 'Something went wrong while loading this information. Please try again.',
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
        message: 'Sign in with your Aryuki account to continue.',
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
        message: 'Something went wrong while loading this information. Please try again.',
      };
    }

    const parsed = parser(parsedBody);
    if (!parsed) {
      return {
        kind: 'error',
        status: response.status,
        code: 'invalid_response_schema',
        message: 'Something went wrong while loading this information. Please try again.',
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
        message: 'The request took too long. Please try again.',
      };
    }
    return {
      kind: 'error',
      code: 'network_error',
      message: 'Could not connect to Aryuki Billing. Check your connection and try again.',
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
        message: detail ?? 'Sign-out could not be completed. Reload the page and try again.',
      };
    }

    if (response.status === 404 || response.status === 405 || response.status === 501) {
      return {
        kind: 'error',
        status: response.status,
        code,
        requestId,
        message: detail ?? 'Sign-out is not available right now. Please try again later.',
      };
    }

    return {
      kind: 'error',
      status: response.status,
      code,
      requestId,
      message: detail ?? 'Sign-out could not be completed. Please try again.',
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return {
        kind: 'error',
        status: 504,
        code: 'request_timeout',
        message: 'Sign-out took too long. Please try again.',
      };
    }
    return {
      kind: 'error',
      code: 'network_error',
      message: 'Could not connect to Aryuki Billing. Check your connection and try again.',
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

const startedCheckoutMessages: Record<string, string> = {
  checkout_not_found: 'This checkout has already finished or was closed.',
  checkout_closed: 'This checkout was closed and can no longer be paid. You can start a new one.',
  offer_unavailable: 'This item is no longer on sale, so the checkout was closed. No payment was taken.',
  checkout_reconciliation_required: 'Stripe hasn’t confirmed this checkout yet. Try again in a minute.',
  checkout_unavailable: 'Online checkout is not available right now.',
};

/** Checkouts the signed-in customer started and hasn't paid or closed. */
export async function listStartedCheckouts(fetcher: typeof fetch = fetch): Promise<StartedCheckout[]> {
  const response = await fetcher('/v1/me/checkouts', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } }).catch(() => null);
  if (!response?.ok) return [];
  const body: unknown = await response.json().catch(() => null);
  if (!isRecord(body) || !Array.isArray(body.items)) return [];
  return body.items.filter((item): item is StartedCheckout => isRecord(item) && typeof item.order_id === 'string'
    && typeof item.unit_amount === 'number' && typeof item.currency === 'string' && ['open', 'starting', 'closing'].includes(item.state as string));
}

/** Continue (back to Stripe's payment page) or cancel a started checkout. */
export async function actOnStartedCheckout(orderId: string, action: 'continue' | 'cancel', fetcher: typeof fetch = fetch): Promise<StartedCheckoutAction> {
  if (!/^[0-9a-f-]{36}$/.test(orderId)) return { kind: 'error', status: 400, message: 'This checkout can’t be found.' };
  const response = await fetcher('/v1/me/checkouts/' + orderId + '/' + action, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'manual', headers: { Accept: 'application/json' },
  }).catch(() => null);
  if (!response) return { kind: 'error', status: 0, message: 'Your connection was interrupted. Check your connection and try again.' };
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code = isRecord(body) && typeof body.code === 'string' ? body.code : undefined;
    return { kind: 'error', status: response.status, code, message: (code && startedCheckoutMessages[code]) ?? 'Something went wrong. Try again in a minute.' };
  }
  if (isRecord(body) && typeof body.url === 'string') {
    const url = validateStripeCheckoutUrl(body.url);
    return url ? { kind: 'redirect', url } : { kind: 'error', status: 200, message: 'For your safety, the payment page address could not be verified.' };
  }
  const state = isRecord(body) ? body.state : null;
  return state === 'paid' || state === 'closed' || state === 'closing' ? { kind: 'done', state } : { kind: 'error', status: 200, message: 'Something went wrong. Try again in a minute.' };
}

export async function createCheckoutSession(
  request: CheckoutSessionRequest,
  fetcher: typeof fetch = fetch,
  timeoutMs = 15_000,
): Promise<CheckoutSessionResult> {
  const priceCode = asNonEmptyString(request.price_code);
  const topupAmount = request.topup_amount;
  const operationId = asNonEmptyString(request.operation_id);
  const quantity = request.quantity;
  const topup = Number.isSafeInteger(topupAmount) && (topupAmount as number) > 0;

  if ((!priceCode && !topup) || !operationId || !Number.isSafeInteger(quantity) || quantity < 1) {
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
      body: JSON.stringify(topup ? { topup_amount: topupAmount, quantity, operation_id: operationId } : {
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
            'This purchase is not available for your account right now.',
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
            'A checkout for this item is already in progress. Trying again continues the same checkout.',
          orderId: isRecord(parsedBody) && typeof parsedBody.order_id === 'string' ? parsedBody.order_id : undefined,
        };
      }

      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return {
          kind: 'not_enabled',
          status: response.status,
          code,
          requestId,
          operationId,
          message: detail ?? 'Online checkout is not available right now.',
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
              ? 'Too many checkout attempts. Wait a moment and try again.'
              : 'Checkout is temporarily unavailable. Please try again shortly.'),
        };
      }

      return {
        kind: 'error',
        status: response.status,
        code,
        requestId,
        retryAfter,
        operationId,
        message: detail ?? 'Checkout could not be started. Please try again.',
      };
    }

    if (!isJson || !isRecord(parsedBody)) {
      return {
        kind: 'error',
        status: response.status,
        code: 'invalid_content_type',
        operationId,
        message: 'Checkout could not be started. Please try again.',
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
        message: 'Checkout could not be started. Please try again.',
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
          'For your safety, checkout was stopped because the payment page address could not be verified.',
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
          'Checkout took too long to start. Trying again is safe and will not charge you twice.',
      };
    }
    return {
      kind: 'error',
      code: 'network_error',
      operationId,
      message:
        'Could not connect to Aryuki Billing. Trying again is safe and will not charge you twice.',
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function saveAdminCatalogProduct(
  productId: string,
  presentation: CatalogPresentation,
  fetcher: typeof fetch = fetch,
  timeoutMs = 15_000,
): Promise<AdminCatalogSaveResult> {
  if (!isValidProductId(productId)) {
    return {
      kind: 'invalid',
      status: 400,
      code: 'invalid_product_id',
      message: 'Product ID is not valid for catalog presentation updates.',
    };
  }

  const normalized = normalizePresentationForSave(presentation);
  const validationErrors = validateCatalogPresentationDraft(normalized);
  if (validationErrors.length > 0) {
    return {
      kind: 'invalid',
      status: 400,
      code: 'invalid_catalog_presentation',
      message: validationErrors[0],
    };
  }

  const endpoint = buildAdminCatalogProductEndpoint(productId);
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(endpoint, {
      method: 'PUT',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        revision: normalized.revision,
        listing: normalized.listing,
        detail: normalized.detail,
      }),
      signal: controller.signal,
    });

    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      return {
        kind: 'unauthenticated',
        status: 401,
        code: 'redirect_required',
        message: 'Sign in with an authorized catalog admin account before saving changes.',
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
          message: detail ?? 'Your session is not signed in. Sign in to save catalog presentation changes.',
        };
      }
      if (response.status === 403) {
        return {
          kind: 'forbidden',
          status: 403,
          code,
          requestId,
          message: detail ?? 'Catalog write permission is required to save this product presentation.',
        };
      }
      if (response.status === 404) {
        return {
          kind: 'not_found',
          status: 404,
          code,
          requestId,
          message: detail ?? `Product ${productId} was not found in the active billing catalog.`,
        };
      }
      if (response.status === 409) {
        return {
          kind: 'conflict',
          status: 409,
          code,
          requestId,
          message:
            detail ??
            'Someone else saved a newer version of this product. Reload it before saving again.',
        };
      }
      if (response.status === 400) {
        return {
          kind: 'invalid',
          status: 400,
          code,
          requestId,
          message: detail ?? 'Some fields were not accepted. Check them and try again.',
        };
      }
      if (response.status === 502 || response.status === 503 || response.status === 504) {
        return {
          kind: 'unavailable',
          status: response.status,
          code,
          requestId,
          retryAfter,
          message: detail ?? 'Catalog admin saving is temporarily unavailable. Try again shortly.',
        };
      }
      return {
        kind: 'error',
        status: response.status,
        code,
        requestId,
        message: detail ?? 'The product presentation could not be saved. Please try again.',
      };
    }

    if (!isJson || parsedBody === null) {
      return {
        kind: 'error',
        status: response.status,
        code: 'invalid_content_type',
        message: 'The product presentation could not be loaded. Please try again.',
      };
    }

    const parsed = parseCatalogPresentation(parsedBody);
    if (!parsed) {
      return {
        kind: 'error',
        status: response.status,
        code: 'invalid_response_schema',
        message: 'The product presentation could not be loaded. Please try again.',
      };
    }

    return {
      kind: 'ready',
      data: parsed,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return {
        kind: 'unavailable',
        status: 504,
        code: 'request_timeout',
        message: 'Saving catalog presentation timed out before the server responded.',
      };
    }
    return {
      kind: 'error',
      code: 'network_error',
      message: 'Could not connect to Aryuki Billing. Check your connection and try again.',
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function uploadCatalogMedia(
  file: Blob,
  fetcher: typeof fetch = fetch,
  timeoutMs = 20_000,
): Promise<CatalogMediaUploadResult> {
  const contentType = file.type.trim().toLowerCase();
  if (!(ALLOWED_CATALOG_IMAGE_TYPES as readonly string[]).includes(contentType)) {
    return {
      kind: 'invalid',
      status: 400,
      code: 'invalid_catalog_image',
      message: 'Only PNG, JPEG, WebP, and GIF images are supported.',
    };
  }

  if (file.size <= 0) {
    return {
      kind: 'invalid',
      status: 400,
      code: 'invalid_catalog_image',
      message: 'Selected image file is empty.',
    };
  }

  if (file.size > CATALOG_MEDIA_MAX_BYTES) {
    return {
      kind: 'too_large',
      status: 413,
      code: 'catalog_image_too_large',
      message: `Image exceeds the ${formatBytes(CATALOG_MEDIA_MAX_BYTES)} upload limit.`,
    };
  }

  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(BILLING_ENDPOINTS.adminCatalogMedia, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'manual',
      headers: {
        'Content-Type': contentType,
        Accept: 'application/json',
      },
      body: file,
      signal: controller.signal,
    });

    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      return {
        kind: 'unauthenticated',
        status: 401,
        code: 'redirect_required',
        message: 'Sign in with an authorized catalog admin account before uploading images.',
      };
    }

    const resType = response.headers.get('content-type') ?? '';
    const isJson = resType.toLowerCase().includes('application/json');
    const parsedBody: unknown = isJson ? await response.json().catch(() => null) : null;

    if (!response.ok) {
      const { code, detail, requestId, retryAfter } = extractErrorMeta(parsedBody, response.headers);

      if (response.status === 401) {
        return {
          kind: 'unauthenticated',
          status: 401,
          code,
          requestId,
          message: detail ?? 'Your session is not signed in. Sign in to upload catalog media.',
        };
      }
      if (response.status === 403) {
        return {
          kind: 'forbidden',
          status: 403,
          code,
          requestId,
          message: detail ?? 'Catalog write permission is required to upload catalog images.',
        };
      }
      if (response.status === 413) {
        return {
          kind: 'too_large',
          status: 413,
          code,
          requestId,
          message: detail ?? `Image exceeds the ${formatBytes(CATALOG_MEDIA_MAX_BYTES)} limit.`,
        };
      }
      if (response.status === 400) {
        return {
          kind: 'invalid',
          status: 400,
          code,
          requestId,
          message: detail ?? 'The uploaded file was not accepted as a valid PNG, JPEG, WebP, or GIF image.',
        };
      }
      if (response.status === 502 || response.status === 503 || response.status === 504) {
        return {
          kind: 'unavailable',
          status: response.status,
          code,
          requestId,
          retryAfter,
          message: detail ?? 'Catalog media storage is temporarily unavailable. Try again shortly.',
        };
      }
      return {
        kind: 'error',
        status: response.status,
        code,
        requestId,
        message: detail ?? 'The image could not be uploaded. Please try again.',
      };
    }

    if (!isJson || !isRecord(parsedBody)) {
      return {
        kind: 'error',
        status: response.status,
        code: 'invalid_content_type',
        message: `${BILLING_ENDPOINTS.adminCatalogMedia} returned a non-JSON response.`,
      };
    }

    const safeUrl = sanitizeCatalogMediaUrl(parsedBody.url);
    if (!safeUrl) {
      return {
        kind: 'error',
        status: response.status,
        code: 'unsafe_media_url',
        message: 'Upload blocked: server returned an image URL outside the same-origin /catalog-media/ path.',
      };
    }

    return {
      kind: 'ready',
      url: safeUrl,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return {
        kind: 'unavailable',
        status: 504,
        code: 'request_timeout',
        message: 'Image upload timed out before the server responded.',
      };
    }
    return {
      kind: 'error',
      code: 'network_error',
      message: `Could not reach ${BILLING_ENDPOINTS.adminCatalogMedia}. Check your connection and try again.`,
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
  return new Intl.DateTimeFormat('en', {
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
    return new Intl.NumberFormat('en', {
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
