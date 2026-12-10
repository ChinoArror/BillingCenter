export type NavSection = 'billing' | 'orders' | 'usage' | 'entitlements' | 'notifications';

export type AppRoute =
  | { kind: 'section'; section: NavSection }
  | { kind: 'product'; productId: string }
  | { kind: 'admin_catalog' }
  | { kind: 'admin_storage' };

export type ResourceState<T> =
  | { kind: 'loading' }
  | { kind: 'ready'; data: T; fetchedAt: string }
  | { kind: 'unauthenticated'; status: 401; code?: string; requestId?: string; message: string }
  | { kind: 'forbidden'; status: 403; code?: string; requestId?: string; message: string }
  | { kind: 'not_enabled'; status: 404 | 405 | 501; code?: string; requestId?: string; message: string }
  | { kind: 'unavailable'; status: number; code?: string; requestId?: string; retryAfter?: string; message: string }
  | { kind: 'error'; status?: number; code?: string; requestId?: string; message: string };

export interface SessionResponse {
  authenticated: boolean;
  user_uuid: string | null;
  email: string | null;
  display_name: string | null;
  sid: string | null;
  catalog_admin: boolean;
  workspace?: string;
  principal_kind?: 'user'|'admin';
  admin_scopes?: string[];
  storage_admin?: true;
  portal_available?: true;
}

export interface CatalogItem {
  id: string;
  productId: string | null;
  name: string;
  description: string | null;
  kind: string | null;
  accessModel: string | null;
  currency: string | null;
  unitAmount: number | null;
  interval: string | null;
  status: string | null;
  appId: string | null;
  priceCode: string | null;
  listingImageUrl: string | null;
  listingImageRatio: ImageRatio;
  listingBadge: string | null;
  detailAvailable: boolean;
  /** Custom products: what the purchase gives (the saved gift's contents). */
  includes: import('./gift-parts').GiftPart[] | null;
  /** Subscription plans: an App's plan, a platform AI tier, or a platform storage plan. */
  planGroup?: 'app' | 'ai' | 'storage' | null;
}

/** The AI credit top-up offer: the customer chooses a whole-dollar amount in [min, max]; credit units = amount x unitsPerHkd (1 credit = 1,000,000 units = US$1). */
export interface TopupOffer {
  currency: string;
  min: number;
  max: number;
  unitsPerHkd: number;
  validityDays: number;
}

export interface CatalogResponse {
  items: CatalogItem[];
  topup?: TopupOffer | null;
}

/** Aspect ratios an administrator can choose for store images. */
export const IMAGE_RATIOS = ['1:1', '4:3', '3:2', '16:9', '21:9', '9:16'] as const;
export type ImageRatio = (typeof IMAGE_RATIOS)[number];

export interface ProductDetailResponse {
  product_id: string;
  title: string;
  summary: string | null;
  body: string | null;
  images: string[];
  imageRatios: ImageRatio[];
  features: string[];
  offers: CatalogItem[];
}

export interface CatalogListingPresentation {
  visible: boolean;
  title: string;
  summary: string;
  image_url: string;
  image_ratio: ImageRatio;
  badge: string;
  position: number;
}

export interface CatalogDetailPresentation {
  visible: boolean;
  title: string;
  summary: string;
  body: string;
  images: string[];
  image_ratios: ImageRatio[];
  features: string[];
}

export interface CatalogPresentation {
  revision: number;
  listing: CatalogListingPresentation;
  detail: CatalogDetailPresentation;
}

export interface AdminCatalogProduct {
  product_id: string;
  name: string;
  state: string;
  presentation: CatalogPresentation;
}

export interface AdminCatalogProductsResponse {
  items: AdminCatalogProduct[];
}

export type AdminCatalogSaveResult =
  | {
      kind: 'ready';
      data: CatalogPresentation;
    }
  | {
      kind: 'unauthenticated';
      status: 401;
      code?: string;
      requestId?: string;
      message: string;
    }
  | {
      kind: 'forbidden';
      status: 403;
      code?: string;
      requestId?: string;
      message: string;
    }
  | {
      kind: 'conflict';
      status: 409;
      code?: string;
      requestId?: string;
      message: string;
    }
  | {
      kind: 'not_found';
      status: 404;
      code?: string;
      requestId?: string;
      message: string;
    }
  | {
      kind: 'invalid';
      status: 400;
      code?: string;
      requestId?: string;
      message: string;
    }
  | {
      kind: 'unavailable';
      status: number;
      code?: string;
      requestId?: string;
      retryAfter?: string;
      message: string;
    }
  | {
      kind: 'error';
      status?: number;
      code?: string;
      requestId?: string;
      message: string;
    };

export type CatalogMediaUploadResult =
  | {
      kind: 'ready';
      url: string;
    }
  | {
      kind: 'unauthenticated';
      status: 401;
      code?: string;
      requestId?: string;
      message: string;
    }
  | {
      kind: 'forbidden';
      status: 403;
      code?: string;
      requestId?: string;
      message: string;
    }
  | {
      kind: 'too_large';
      status: 413;
      code?: string;
      requestId?: string;
      message: string;
    }
  | {
      kind: 'invalid';
      status: 400;
      code?: string;
      requestId?: string;
      message: string;
    }
  | {
      kind: 'unavailable';
      status: number;
      code?: string;
      requestId?: string;
      retryAfter?: string;
      message: string;
    }
  | {
      kind: 'error';
      status?: number;
      code?: string;
      requestId?: string;
      message: string;
    };

export interface OrderItem {
  order_id: string;
  price_code: string;
  quantity: number;
  currency: string;
  unit_amount: number;
  status: string;
  created_at: string | null;
}

export interface OrdersResponse {
  items: OrderItem[];
}

export interface CheckoutSessionRequest {
  /** A product price, or topup_amount (HKD, whole dollars) for an AI credit top-up. */
  price_code?: string;
  topup_amount?: number;
  quantity: number;
  operation_id: string;
}

export interface CheckoutSessionData {
  order_id: string;
  url: string;
}

/** A checkout the customer started and hasn't paid or closed yet. */
export interface StartedCheckout {
  order_id: string;
  product_name: string | null;
  app_id: string | null;
  order_kind: 'lifetime' | 'subscription';
  currency: string;
  unit_amount: number;
  interval: 'month' | 'year' | null;
  /** open: Stripe's payment page is ready; starting: still being confirmed with Stripe; closing: being canceled. */
  state: 'open' | 'starting' | 'closing';
  created_at: string;
}

/** Outcome of continuing or canceling a started checkout. */
export type StartedCheckoutAction =
  | { kind: 'redirect'; url: string }
  | { kind: 'done'; state: 'paid' | 'closed' | 'closing' }
  | { kind: 'error'; status: number; code?: string; message: string };

export type CheckoutSessionResult =
  | {
      kind: 'ready';
      data: CheckoutSessionData;
      operationId: string;
    }
  | {
      kind: 'unauthenticated';
      status: 401;
      code?: string;
      requestId?: string;
      operationId: string;
      message: string;
    }
  | {
      kind: 'forbidden';
      status: 403;
      code?: string;
      requestId?: string;
      operationId: string;
      message: string;
    }
  | {
      kind: 'conflict';
      status: 409;
      code?: string;
      requestId?: string;
      operationId: string;
      /** With code checkout_in_progress: the checkout already started for this App. */
      orderId?: string;
      message: string;
    }
  | {
      kind: 'not_enabled';
      status: 404 | 405 | 501;
      code?: string;
      requestId?: string;
      operationId: string;
      message: string;
    }
  | {
      kind: 'unavailable';
      status: number;
      code?: string;
      requestId?: string;
      retryAfter?: string;
      operationId: string;
      message: string;
    }
  | {
      kind: 'untrusted_redirect';
      status: 200;
      orderId?: string;
      operationId: string;
      message: string;
    }
  | {
      kind: 'error';
      status?: number;
      code?: string;
      requestId?: string;
      retryAfter?: string;
      operationId: string;
      message: string;
    };

export type LogoutResult =
  | { kind: 'ok' }
  | { kind: 'error'; status?: number; code?: string; requestId?: string; message: string };

export interface QuotaWindow {
  remaining_percent: number;
  resets_at: string | null;
  /** False when the account's plan has no allowance for this window. */
  included?: boolean;
}

export interface UsageSummary {
  session: QuotaWindow;
  weekly: QuotaWindow;
  extra_credits: { available: number | string };
  allow_extra_usage: boolean;
  storage?: { used_bytes: number | string; limit_bytes: number | string };
  reset_cards?: { available: number };
  meters?: Array<{ meter_code: string; available: number | string }>;
}

export interface EntitlementItem {
  id: string;
  app_id: string;
  app_name: string | null;
  access: boolean;
  access_model: string | null;
  source: string | null;
  permanent: boolean | null;
  valid_until: string | null;
  status: string | null;
}

export interface EntitlementsResponse {
  items: EntitlementItem[];
}

export type NotificationCategory =
  | 'security'
  | 'billing'
  | 'usage'
  | 'storage'
  | 'app_updates'
  | 'system'
  | 'other';

export interface NotificationItem {
  id: string;
  category: NotificationCategory;
  title: string;
  body: string | null;
  important: boolean;
  read: boolean;
  created_at: string | null;
  action_url: string | null;
  source: string | null;
}

export interface NotificationsResponse {
  items: NotificationItem[];
  unread_count: number;
}

export interface NotificationPreferenceRow {
  key: string;
  label: string;
  value: string;
  group: 'channels' | 'usage_alerts' | 'subscriptions' | 'other';
}

export interface NotificationPreferencesResponse {
  rows: NotificationPreferenceRow[];
  rawKeysCount: number;
}

export interface EndpointDiagnostic {
  id: string;
  label: string;
  endpoint: string;
  requiresAuth: boolean;
  state: ResourceState<unknown>;
}
