<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import {
  AlertCircle,
  Bell,
  BookOpen,
  Code2,
  CreditCard,
  Gauge,
  LayoutGrid,
  LogIn,
  LogOut,
  Receipt,
  RefreshCw,
  UserCheck,
  X,
} from '@lucide/vue';
import type {
  CatalogItem,
  CatalogResponse,
  CheckoutSessionResult,
  EndpointDiagnostic,
  EntitlementsResponse,
  NavSection,
  NotificationPreferencesResponse,
  NotificationsResponse,
  OrdersResponse,
  ProductDetailResponse,
  ResourceState,
  SessionResponse,
  UsageSummary,
} from './lib/api-types';
import {
  ACCOUNT_LOGIN_URL,
  BILLING_ENDPOINTS,
  BILLING_LOGIN_URL,
  CheckoutOperationTracker,
  buildLoginUrl,
  buildLoginUrlForPath,
  buildProductPath,
  buildProductDetailEndpoint,
  parseAppRoute,
  parseProductDetailResponse,
  ADMIN_CATALOG_PATH,
  createCheckoutSession,
  fetchResource,
  logoutSession,
  parseCatalogResponse,
  parseEntitlementsResponse,
  parseNotificationPreferencesResponse,
  parseNotificationsResponse,
  parseOrdersResponse,
  parseSessionResponse,
  parseUsageResponse,
  validateStripeCheckoutUrl,
} from './lib/billing-api';
import { useThemeMode } from './lib/theme';
import AppDialog from './components/AppDialog.vue';
import BillingSection from './components/BillingSection.vue';
import CheckoutDialog from './components/CheckoutDialog.vue';
import EntitlementsSection from './components/EntitlementsSection.vue';
import NotificationsSection from './components/NotificationsSection.vue';
import OrdersSection from './components/OrdersSection.vue';
import ThemeToggle from './components/ThemeToggle.vue';
import UsageSection from './components/UsageSection.vue';
import ProductDetailView from './components/ProductDetailView.vue';
import AdminCatalogView from './components/AdminCatalogView.vue';
import AdminStorageCheck from './components/AdminStorageCheck.vue';
import AdminWorkspace from './components/AdminWorkspace.vue';
import AdminRefunds from './components/AdminRefunds.vue';
import AdminAccess from './components/AdminAccess.vue';
import AdminDisputes from './components/AdminDisputes.vue';
import BillingLanding from './components/BillingLanding.vue';
import AccountMenu from './components/AccountMenu.vue';
import BillingNotices from './components/BillingNotices.vue';
import AdminUsers from './components/AdminUsers.vue';
import AdminGifts from './components/AdminGifts.vue';
import AdminRegistrationGifts from './components/AdminRegistrationGifts.vue';
import AdminOperations from './components/AdminOperations.vue';
import AdminMeters from './components/AdminMeters.vue';
import AdminModels from './components/AdminModels.vue';
import AdminPricing from './components/AdminPricing.vue';
import UserResetCards from './components/UserResetCards.vue';
import UserSubscriptions from './components/UserSubscriptions.vue';
import AdminSubscriptions from './components/AdminSubscriptions.vue';

const VALID_SECTIONS: NavSection[] = ['billing', 'orders', 'usage', 'entitlements', 'notifications'];

const SECTION_META: Record<
  NavSection,
  { label: string; title: string; description: string }
> = {
  billing: {
    label: 'Billing',
    title: 'Plans, catalog, and checkout',
    description:
      'Review live offers from the billing catalog, launch Stripe Checkout, and inspect your live order status.',
  },
  orders: {
    label: 'Orders',
    title: 'Orders and transactions',
    description:
      'Review live checkout orders, pricing, quantities, and server-confirmed payment statuses from your account.',
  },
  usage: {
    label: 'Usage',
    title: 'Usage windows and AI credits',
    description:
      'Track your 5-hour session and 7-day weekly remaining percentages separately from purchased Extra AI Credits and storage.',
  },
  entitlements: {
    label: 'Entitlements',
    title: 'Application entitlements',
    description:
      'Inspect active subscriptions, permanent one-time app grants, and access sources attached to your Aryuki account.',
  },
  notifications: {
    label: 'Notifications',
    title: 'Billing notifications and preferences',
    description:
      'Read billing, quota, storage, and app release messages alongside your active notification delivery preferences.',
  },
};

const NAV_ITEMS = [
  { id: 'billing' as const, label: 'Billing', icon: CreditCard },
  { id: 'orders' as const, label: 'Orders', icon: Receipt },
  { id: 'usage' as const, label: 'Usage', icon: Gauge },
  { id: 'entitlements' as const, label: 'Entitlements', icon: LayoutGrid },
  { id: 'notifications' as const, label: 'Notifications', icon: Bell },
];

const { theme, setTheme } = useThemeMode();

function parseHashSection(): NavSection {
  if (typeof window === 'undefined') return 'billing';
  const cleaned = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
  if (cleaned === 'transactions') return 'orders';
  return (VALID_SECTIONS as string[]).includes(cleaned) ? (cleaned as NavSection) : 'billing';
}

function detectCheckoutReturn(): 'returned' | 'canceled' | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const checkout = params.get('checkout')?.trim().toLowerCase();
  if (
    checkout === 'cancel' ||
    checkout === 'canceled' ||
    checkout === 'cancelled' ||
    params.get('canceled') === '1'
  ) {
    return 'canceled';
  }
  if (
    checkout === 'success' ||
    checkout === 'return' ||
    checkout === 'complete' ||
    params.has('session_id')
  ) {
    return 'returned';
  }
  return null;
}

const pathname=location.pathname.replace(/\/$/,'') || '/';
const legacySection=/^#\/?(?:billing|orders|transactions|usage|entitlements|notifications)$/i.test(location.hash);
const landing=pathname==='/' && !legacySection && !detectCheckoutReturn();
const userWorkspace=/^\/user\/([A-Za-z0-9_-]+)(?:\/([a-z-]+))?$/.exec(pathname);
const adminWorkspace=/^\/dash(?:\/([a-z-]+))?$/.exec(pathname);
const userViews: Record<string,NavSection> = {
  usage:'usage',transactions:'orders',apps:'entitlements',storage:'usage',notifications:'notifications',settings:'notifications',
  subscriptions:'entitlements','reset-cards':'usage',
};
const userArea=userWorkspace?.[2];
const adminArea=adminWorkspace?.[1];
const activeSection = ref<NavSection>(userArea ? userViews[userArea] || 'billing' : parseHashSection());
const page = parseAppRoute(pathname, location.hash);
const productId = page.kind === 'product' ? page.productId : '';
const detailState = ref<ResourceState<ProductDetailResponse>>({ kind: 'loading' });
const refreshing = ref(false);
const signingOut = ref(false);
const logoutError = ref<string | null>(null);
const statusAnnouncement = ref('');
const showDiagnostics = ref(false);
const checkoutReturnNotice = ref<'returned' | 'canceled' | null>(detectCheckoutReturn());

const sessionState = ref<ResourceState<SessionResponse>>({ kind: 'loading' });
const catalogState = ref<ResourceState<CatalogResponse>>({ kind: 'loading' });
const ordersState = ref<ResourceState<OrdersResponse>>({ kind: 'loading' });
const usageState = ref<ResourceState<UsageSummary>>({ kind: 'loading' });
const entitlementsState = ref<ResourceState<EntitlementsResponse>>({ kind: 'loading' });
const notificationsState = ref<ResourceState<NotificationsResponse>>({ kind: 'loading' });
const preferencesState = ref<ResourceState<NotificationPreferencesResponse>>({ kind: 'loading' });

const operationTracker = new CheckoutOperationTracker();
const checkoutItem = ref<CatalogItem | null>(null);
const checkoutQuantity = ref(1);
const checkoutSubmitting = ref(false);
const checkoutResult = ref<CheckoutSessionResult | null>(null);
const activeOperationId = ref<string | null>(null);

const currentMeta = computed(() => SECTION_META[activeSection.value]);
const loginUrl = computed(() => userWorkspace || adminWorkspace || page.kind !== 'section'
  ? buildLoginUrlForPath(location.pathname + location.search) : '/auth/login');
const isCatalogAdmin = computed(() => sessionState.value.kind === 'ready' && sessionState.value.data.catalog_admin);
const isStorageAdmin = computed(() => sessionState.value.kind === 'ready' && sessionState.value.data.storage_admin);
const canReviewRefunds = computed(() => sessionState.value.kind === 'ready' &&
  sessionState.value.data.admin_scopes?.includes('payments:refund'));
const sessionIdentity=computed(()=>sessionState.value.kind==='ready' && sessionState.value.data.authenticated ? sessionState.value.data : null);
const isOwner=computed(()=>sessionIdentity.value?.admin_scopes?.includes('owner')===true);
const workspace = computed(() => sessionState.value.kind === 'ready' ? sessionState.value.data.workspace : undefined);
const workspaceDenied = computed(() => sessionState.value.kind === 'ready' && (adminWorkspace
  ? sessionState.value.data.principal_kind!=='admin'
  : Boolean(userWorkspace && (userWorkspace[1]!==sessionState.value.data.user_uuid || userWorkspace[1]==='admin'))));
const userNavigation = [
  ['', 'Overview'],['usage','Usage'],['subscriptions','Subscriptions'],['transactions','Transactions'],['apps','My Apps'],
  ['storage','Storage'],['reset-cards','Reset Cards'],['notifications','Notifications'],['settings','Settings'],
];
const adminScopes = computed(() => sessionIdentity.value?.admin_scopes ?? []);
const hasScope = (scope: string) => adminScopes.value.includes(scope) || adminScopes.value.includes('owner');
const adminTitles: Record<string,string> = {
  users:'Users', 'reset-cards':'Users and reset cards', gifts:'Gifts', 'registration-gifts':'Registration gifts', orders:'Orders', apps:'Applications', products:'Product presentation',
  prices:'Prices and product lifecycle', subscriptions:'Subscription offerings', refunds:'Refunds', disputes:'Disputes', meters:'Resource meters', models:'Models and rate limits',
  'rate-limits':'Models and rate limits', storage:'Storage', audit:'Audit log', reconciliation:'Reconciliation', health:'System health',
  access:'Administrator access', notifications:'Notifications',
};
const showPortal = computed(() => sessionState.value.kind === 'ready' && sessionState.value.data.portal_available);
const openingPortal = ref(false);
const portalError = ref(false);

async function openPortal() {
  if (openingPortal.value) return;
  openingPortal.value = true;
  portalError.value = false;
  try {
    const response = await fetch('/v1/billing/portal', {
      method: 'POST', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error('Portal request failed');
    const target = new URL((await response.json()).url);
    if (target.origin !== 'https://billing.stripe.com' || target.username || target.password
        || !/^\/p\/session(?:\/|$)/.test(target.pathname)) throw new Error('Invalid Portal URL');
    window.location.assign(target.href);
  } catch {
    portalError.value = true;
  } finally {
    openingPortal.value = false;
  }
}

async function loadProduct() {
  if (!productId) return;
  detailState.value = { kind: 'loading' };
  detailState.value = await fetchResource(buildProductDetailEndpoint(productId), parseProductDetailResponse);
}

const openProduct = (id: string) => location.assign(buildProductPath(id));
const editProduct = (id: string) => location.assign(`${ADMIN_CATALOG_PATH}?product=${encodeURIComponent(id)}`);

const isAuthenticated = computed(
  () => sessionState.value.kind === 'ready' && sessionState.value.data.authenticated,
);

const sessionDisplayLabel = computed(() => {
  if (sessionState.value.kind !== 'ready' || !sessionState.value.data.authenticated) {
    return null;
  }
  return (
    sessionState.value.data.display_name ||
    sessionState.value.data.email ||
    'Signed in'
  );
});

const unreadCount = computed(() =>
  notificationsState.value.kind === 'ready' ? notificationsState.value.data.unread_count : 0,
);

const diagnostics = computed<EndpointDiagnostic[]>(() => [
  {
    id: 'session',
    label: 'Billing Session',
    endpoint: BILLING_ENDPOINTS.session,
    requiresAuth: true,
    state: sessionState.value,
  },
  {
    id: 'catalog',
    label: 'Public Catalog',
    endpoint: BILLING_ENDPOINTS.catalog,
    requiresAuth: false,
    state: catalogState.value,
  },
  {
    id: 'orders',
    label: 'Orders & Transactions',
    endpoint: BILLING_ENDPOINTS.orders,
    requiresAuth: true,
    state: ordersState.value,
  },
  {
    id: 'usage',
    label: 'Usage Summary',
    endpoint: BILLING_ENDPOINTS.usage,
    requiresAuth: true,
    state: usageState.value,
  },
  {
    id: 'entitlements',
    label: 'App Entitlements',
    endpoint: BILLING_ENDPOINTS.entitlements,
    requiresAuth: true,
    state: entitlementsState.value,
  },
  {
    id: 'notifications',
    label: 'Notifications Inbox',
    endpoint: BILLING_ENDPOINTS.notifications,
    requiresAuth: true,
    state: notificationsState.value,
  },
  {
    id: 'preferences',
    label: 'Notification Preferences',
    endpoint: BILLING_ENDPOINTS.notificationPreferences,
    requiresAuth: true,
    state: preferencesState.value,
  },
]);

function diagnosticLabel(state: ResourceState<unknown>): string {
  switch (state.kind) {
    case 'loading':
      return 'Loading';
    case 'ready':
      return 'HTTP 200 · Ready';
    case 'unauthenticated':
      return `HTTP ${state.status} · Sign in required`;
    case 'forbidden':
      return `HTTP ${state.status} · Forbidden`;
    case 'not_enabled':
      return `HTTP ${state.status} · Not enabled`;
    case 'unavailable':
      return `HTTP ${state.status} · Unavailable`;
    case 'error':
      return state.status ? `HTTP ${state.status} · Error` : state.code ?? 'Network error';
  }
}

async function loadSession() {
  sessionState.value = { kind: 'loading' };
  sessionState.value = await fetchResource(BILLING_ENDPOINTS.session, parseSessionResponse);
}

async function loadCatalog() {
  catalogState.value = { kind: 'loading' };
  catalogState.value = await fetchResource(BILLING_ENDPOINTS.catalog, parseCatalogResponse);
}

async function loadOrders() {
  ordersState.value = { kind: 'loading' };
  ordersState.value = await fetchResource(BILLING_ENDPOINTS.orders, parseOrdersResponse);
}

async function loadUsage() {
  usageState.value = { kind: 'loading' };
  usageState.value = await fetchResource(BILLING_ENDPOINTS.usage, parseUsageResponse);
}

async function loadEntitlements() {
  entitlementsState.value = { kind: 'loading' };
  entitlementsState.value = await fetchResource(
    BILLING_ENDPOINTS.entitlements,
    parseEntitlementsResponse,
  );
}

async function loadNotifications() {
  notificationsState.value = { kind: 'loading' };
  notificationsState.value = await fetchResource(
    BILLING_ENDPOINTS.notifications,
    parseNotificationsResponse,
  );
}

async function loadPreferences() {
  preferencesState.value = { kind: 'loading' };
  preferencesState.value = await fetchResource(
    BILLING_ENDPOINTS.notificationPreferences,
    parseNotificationPreferencesResponse,
  );
}

async function refreshAll(announce = false) {
  refreshing.value = true;
  await Promise.all([
    loadSession(),
    loadCatalog(),
    loadOrders(),
    loadUsage(),
    loadEntitlements(),
    loadNotifications(),
    loadPreferences(),
  ]);
  refreshing.value = false;
  if (announce) {
    statusAnnouncement.value = 'Refreshed live billing endpoints.';
  }
}

async function handleSignOut() {
  if (signingOut.value) return;
  signingOut.value = true;
  logoutError.value = null;
  const result = await logoutSession();
  signingOut.value = false;

  if (result.kind === 'ok') {
    operationTracker.clearAll();
    checkoutItem.value = null;
    checkoutResult.value = null;
    activeOperationId.value = null;
    statusAnnouncement.value = 'Signed out of Aryuki Billing.';
    if (userWorkspace || adminWorkspace) { location.assign('/'); return; }
    await refreshAll(false);
    return;
  }

  logoutError.value = result.message;
  statusAnnouncement.value = 'Sign out failed.';
}

function openCheckout(item: CatalogItem) {
  if (!item.priceCode) return;
  checkoutItem.value = item;
  checkoutQuantity.value = 1;
  checkoutResult.value = null;
  activeOperationId.value = operationTracker.peek(item.priceCode, 1);
}

function closeCheckout() {
  if (checkoutSubmitting.value) return;
  checkoutItem.value = null;
  checkoutResult.value = null;
  activeOperationId.value = null;
}

function handleCheckoutQuantityChange(nextQuantity: number) {
  checkoutQuantity.value = nextQuantity;
  checkoutResult.value = null;
  const priceCode = checkoutItem.value?.priceCode;
  activeOperationId.value = priceCode ? operationTracker.peek(priceCode, nextQuantity) : null;
}

async function submitCheckout() {
  const item = checkoutItem.value;
  if (!item || !item.priceCode || checkoutSubmitting.value) return;

  const priceCode = item.priceCode;
  const quantity = checkoutQuantity.value;
  const operationId = operationTracker.getOrCreate(priceCode, quantity);

  activeOperationId.value = operationId;
  checkoutSubmitting.value = true;
  checkoutResult.value = null;

  const result = await createCheckoutSession({
    price_code: priceCode,
    quantity,
    operation_id: operationId,
  });

  checkoutSubmitting.value = false;
  checkoutResult.value = result;

  if (result.kind === 'ready') {
    const trustedUrl = validateStripeCheckoutUrl(result.data.url);
    if (!trustedUrl) {
      checkoutResult.value = {
        kind: 'untrusted_redirect',
        status: 200,
        orderId: result.data.order_id,
        operationId,
        message:
          'Redirect blocked: the server returned a checkout URL outside https://checkout.stripe.com/.',
      };
      return;
    }
    operationTracker.reset(priceCode, quantity);
    statusAnnouncement.value = 'Stripe Checkout session ready. Redirecting.';
    if (typeof window !== 'undefined') {
      window.location.assign(trustedUrl);
    }
    return;
  }

  if (result.kind === 'unauthenticated') {
    void loadSession();
  }
}

function navigateTo(section: NavSection) {
  if (userWorkspace || adminWorkspace) { location.assign('/#'+section); return; }
  if (page.kind !== 'section') {
    location.assign(`/#${section}`);
    return;
  }
  activeSection.value = section;
  if (typeof window !== 'undefined') {
    const nextHash = `#${section}`;
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  }
}

function handleHashChange() {
  activeSection.value = parseHashSection();
}

onMounted(() => {
  window.addEventListener('hashchange', handleHashChange);
  if (landing) void loadSession();
  else {
    void refreshAll(false);
    void loadProduct();
  }
});

onUnmounted(() => {
  window.removeEventListener('hashchange', handleHashChange);
});
</script>

<template>
  <a class="skip-link" href="#main-content">Skip to main content</a>

  <BillingLanding v-if="landing" :signed-in="isAuthenticated">
    <template v-if="sessionIdentity?.user_uuid" #account>
      <div class="header-actions">
        <BillingNotices :admin="sessionIdentity.principal_kind==='admin'" />
        <AccountMenu :key="sessionIdentity.user_uuid" :uuid="sessionIdentity.user_uuid" :admin="sessionIdentity.principal_kind==='admin'"
          :owner="isOwner" :theme="theme" :signing-out="signingOut" @set-theme="setTheme" @sign-out="handleSignOut" />
      </div>
    </template>
  </BillingLanding>
  <div v-else class="billing-shell">
    <aside class="ui-shell-sidebar" aria-label="Workspace sidebar">
      <div class="brand-header">
        <a
          class="brand-link"
          href="/"
        >
          <span class="ui-logo-badge" aria-hidden="true">
            <CreditCard :size="20" :stroke-width="1.75" />
          </span>
          <div class="brand-meta">
            <p class="brand-name">Aryuki Billing</p>
            <p class="brand-sub">Unified billing workspace</p>
          </div>
        </a>
      </div>

      <div>
        <p class="nav-section-label">Workspace</p>
        <nav v-if="adminWorkspace" class="nav-list" aria-label="Billing administration">
          <a class="ui-nav-pill" href="/dash" :aria-current="!adminArea?'page':undefined">Overview</a>
          <a v-if="hasScope('operations:read')" class="ui-nav-pill" href="/dash/users" :aria-current="adminArea==='users' || adminArea==='reset-cards'?'page':undefined">Users</a>
          <a v-if="hasScope('operations:read')" class="ui-nav-pill" href="/dash/gifts" :aria-current="adminArea==='gifts'?'page':undefined">Gifts</a>
          <a v-if="hasScope('operations:read')" class="ui-nav-pill" href="/dash/registration-gifts" :aria-current="adminArea==='registration-gifts'?'page':undefined">Registration gifts</a>
          <a v-if="hasScope('operations:read')" class="ui-nav-pill" href="/dash/orders" :aria-current="adminArea==='orders'?'page':undefined">Orders</a>
          <a v-if="hasScope('operations:read')" class="ui-nav-pill" href="/dash/apps" :aria-current="adminArea==='apps'?'page':undefined">Applications</a>
          <a v-if="isCatalogAdmin" class="ui-nav-pill" href="/dash/prices" :aria-current="adminArea==='prices'?'page':undefined">Prices</a>
          <a v-if="isCatalogAdmin" class="ui-nav-pill" href="/dash/subscriptions" :aria-current="adminArea==='subscriptions'?'page':undefined">Subscriptions</a>
          <a v-if="isCatalogAdmin" class="ui-nav-pill" href="/dash/products" :aria-current="adminArea==='products'?'page':undefined">Products</a>
          <a v-if="hasScope('grants:write')" class="ui-nav-pill" href="/dash/meters" :aria-current="adminArea==='meters'?'page':undefined">Meters</a>
          <a v-if="hasScope('operations:read')" class="ui-nav-pill" href="/dash/models" :aria-current="adminArea==='models' || adminArea==='rate-limits'?'page':undefined">Models</a>
          <a v-if="isStorageAdmin" class="ui-nav-pill" href="/dash/storage" :aria-current="adminArea==='storage'?'page':undefined">Storage</a>
          <a v-if="canReviewRefunds" class="ui-nav-pill" href="/dash/refunds" :aria-current="adminArea==='refunds'?'page':undefined">Refunds</a>
          <a v-if="canReviewRefunds" class="ui-nav-pill" href="/dash/disputes" :aria-current="adminArea==='disputes'?'page':undefined">Disputes</a>
          <a v-if="isOwner" class="ui-nav-pill" href="/dash/access" :aria-current="adminArea==='access'?'page':undefined">Administrator access</a>
          <a v-if="hasScope('operations:read')" class="ui-nav-pill" href="/dash/reconciliation" :aria-current="adminArea==='reconciliation'?'page':undefined">Reconciliation</a>
          <a v-if="hasScope('operations:read')" class="ui-nav-pill" href="/dash/audit" :aria-current="adminArea==='audit'?'page':undefined">Audit log</a>
          <a v-if="hasScope('operations:read')" class="ui-nav-pill" href="/dash/health" :aria-current="adminArea==='health'?'page':undefined">System health</a>
          <a class="ui-nav-pill" href="/dash/notifications" :aria-current="adminArea==='notifications'?'page':undefined">Notifications</a>
          <a class="ui-nav-pill" href="/store">Public store</a>
        </nav>
        <nav v-else-if="userWorkspace && !workspaceDenied" class="nav-list" aria-label="Your Billing workspace">
          <a v-for="[part,label] in userNavigation" :key="part" class="ui-nav-pill"
            :href="'/user/'+encodeURIComponent(userWorkspace[1])+(part?'/'+part:'')"
            :aria-current="(userArea || '')===part?'page':undefined">{{ label }}</a>
        </nav>
        <nav v-else class="nav-list" aria-label="Primary billing navigation">
          <a
            v-for="item in NAV_ITEMS"
            :key="item.id"
            :href="`#${item.id}`"
            class="ui-nav-pill"
            :aria-current="activeSection === item.id ? 'page' : undefined"
            @click.prevent="navigateTo(item.id)"
          >
            <span class="nav-pill-lead">
              <component
                :is="item.icon"
                class="nav-icon"
                :size="18"
                :stroke-width="1.75"
                aria-hidden="true"
              />
              <span>{{ item.label }}</span>
            </span>
            <span
              v-if="item.id === 'notifications' && unreadCount > 0"
              class="nav-badge tabular"
              :aria-label="`${unreadCount} unread notifications`"
            >
              {{ unreadCount }}
            </span>
          </a>
        </nav>
      </div>

      <div class="sidebar-footer">
        <a v-if="workspace && !userWorkspace && !adminWorkspace" class="sidebar-link" :href="workspace">Open workspace</a>
        <p class="nav-section-label">Documentation &amp; Session</p>
        <a class="sidebar-link" href="/user/docs">
          <span class="sidebar-link-lead">
            <BookOpen :size="16" :stroke-width="1.75" aria-hidden="true" />
            <span>User Docs</span>
          </span>
        </a>
        <a class="sidebar-link" href="/dev/docs">
          <span class="sidebar-link-lead">
            <Code2 :size="16" :stroke-width="1.75" aria-hidden="true" />
            <span>Developer Docs</span>
          </span>
        </a>
        <button
          v-if="isAuthenticated"
          type="button"
          class="sidebar-link sidebar-action-btn"
          :disabled="signingOut"
          @click="handleSignOut"
        >
          <span class="sidebar-link-lead">
            <LogOut :size="16" :stroke-width="1.75" aria-hidden="true" />
            <span>{{ signingOut ? 'Signing out…' : 'Sign Out' }}</span>
          </span>
        </button>
        <a
          v-else
          class="sidebar-link"
          :href="BILLING_LOGIN_URL"
        >
          <span class="sidebar-link-lead">
            <LogIn :size="16" :stroke-width="1.75" aria-hidden="true" />
            <span>Sign In</span>
          </span>
        </a>
      </div>
    </aside>

    <div class="billing-main">
      <main id="main-content" tabindex="-1" class="billing-container">
        <header class="ui-page-header">
          <div class="header-copy">
            <h1 v-if="page.kind !== 'product'" class="page-title">{{ adminWorkspace ? (adminArea ? adminTitles[adminArea] ?? 'Billing administration' : 'Billing administration') : userWorkspace ? (userNavigation.find(item=>item[0]===(userArea || ''))?.[1] || 'Your Billing') : page.kind === 'admin_catalog' ? 'Catalog administration' : page.kind === 'admin_storage' ? 'Storage integration check' : currentMeta.title }}</h1>
            <p v-if="page.kind === 'section' && !adminWorkspace" class="page-description">{{ currentMeta.description }}</p>
          </div>

          <div class="header-actions">
            <template v-if="sessionIdentity?.user_uuid">
              <BillingNotices :admin="sessionIdentity.principal_kind==='admin'" />
              <AccountMenu :key="sessionIdentity.user_uuid" :uuid="sessionIdentity.user_uuid" :admin="sessionIdentity.principal_kind==='admin'"
                :owner="isOwner" :theme="theme" :signing-out="signingOut" @set-theme="setTheme" @sign-out="handleSignOut"/>
            </template>
            <ThemeToggle :theme="theme" @change="setTheme" />
            <button
              v-if="adminArea!=='refunds'"
              type="button"
              class="ui-button-secondary"
              :disabled="refreshing"
              aria-label="Refresh live billing data"
              @click="refreshAll(true); loadProduct()"
            >
              <RefreshCw
                :size="16"
                :stroke-width="1.75"
                :class="{ 'spin-icon': refreshing }"
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>

            <template v-if="sessionState.kind === 'loading'">
              <span class="status-pill session-pill" aria-live="polite">
                <RefreshCw :size="14" :stroke-width="1.75" class="spin-icon" aria-hidden="true" />
                <span>Checking session…</span>
              </span>
            </template>

            <template v-else-if="isAuthenticated">
              <span class="status-pill status-pill--success session-pill">
                <UserCheck :size="14" :stroke-width="1.75" aria-hidden="true" />
                <span class="session-pill-label">{{ sessionDisplayLabel }}</span>
              </span>
              <button
                type="button"
                class="ui-button-secondary"
                :disabled="signingOut"
                :aria-busy="signingOut"
                @click="handleSignOut"
              >
                <LogOut :size="16" :stroke-width="1.75" aria-hidden="true" />
                <span>{{ signingOut ? 'Signing out…' : 'Sign Out' }}</span>
              </button>
            </template>

            <a
              v-else
              class="ui-button-primary"
              :href="loginUrl"
            >
              <LogIn :size="16" :stroke-width="1.75" aria-hidden="true" />
              <span>Sign In</span>
            </a>
          </div>
        </header>

        <div
          v-if="logoutError"
          class="inline-notice inline-notice--danger"
          role="alert"
        >
          <div class="inline-notice-row">
            <div class="inline-notice-copy">
              <div class="inline-notice-head">
                <AlertCircle :size="16" :stroke-width="1.75" aria-hidden="true" />
                <strong>Unable to sign out</strong>
              </div>
              <p class="inline-notice-body">{{ logoutError }}</p>
            </div>
            <button
              type="button"
              class="ui-icon-button"
              aria-label="Dismiss sign-out error"
              @click="logoutError = null"
            >
              <X :size="16" :stroke-width="1.75" aria-hidden="true" />
            </button>
          </div>
        </div>

        <p class="sr-only" role="status" aria-live="polite">{{ statusAnnouncement }}</p>

        <div :key="activeSection" class="section-panel">
          <p v-if="workspaceDenied" class="ui-card" role="alert">You don’t have access to this workspace. <a v-if="workspace" :href="workspace">Open your workspace</a></p>
          <p v-else-if="(userWorkspace || adminWorkspace) && !isAuthenticated" class="ui-card" role="status">
            {{ sessionState.kind==='loading' ? 'Checking your session…' : 'Sign in to continue to Billing.' }}
          </p>
          <template v-else-if="adminWorkspace">
            <AdminWorkspace v-if="!adminArea"/>
            <AdminUsers v-else-if="adminArea==='users' || adminArea==='reset-cards'" :can-write="hasScope('grants:write')"/>
            <AdminGifts v-else-if="adminArea==='gifts'" :can-write="hasScope('grants:write')"/>
            <AdminRegistrationGifts v-else-if="adminArea==='registration-gifts'" :can-write="hasScope('grants:write')"/>
            <AdminOperations v-else-if="adminArea==='orders' || adminArea==='apps' || adminArea==='audit' || adminArea==='reconciliation' || adminArea==='health'" :key="adminArea" :view="adminArea"/>
            <AdminMeters v-else-if="adminArea==='meters'"/>
            <AdminModels v-else-if="adminArea==='models' || adminArea==='rate-limits'" :is-owner="isOwner"/>
            <AdminPricing v-else-if="adminArea==='prices'" :is-owner="isOwner"/>
            <AdminSubscriptions v-else-if="adminArea==='subscriptions' && isCatalogAdmin" :can-write="isCatalogAdmin" :is-owner="isOwner"/>
            <AdminCatalogView v-else-if="adminArea==='products'" :login-url="loginUrl"/>
            <AdminStorageCheck v-else-if="adminArea==='storage'" :login-url="loginUrl"/>
            <AdminRefunds v-else-if="adminArea==='refunds'" :login-url="loginUrl"/>
            <AdminDisputes v-else-if="adminArea==='disputes'" />
            <AdminAccess v-else-if="adminArea==='access' && isOwner" />
            <BillingNotices v-else-if="adminArea==='notifications'" admin page />
            <p v-else class="ui-card">This management area is unavailable.</p>
          </template>
          <UserResetCards v-else-if="userArea==='reset-cards'"/>
          <UserSubscriptions v-else-if="userArea==='subscriptions'" :portal-available="Boolean(showPortal)" @open-portal="openPortal"/>
          <p v-else-if="userArea && !userViews[userArea]" class="ui-card">This section is unavailable.</p>
          <ProductDetailView v-else-if="page.kind === 'product'" :product-id="productId" :state="detailState"
            :session-state="sessionState" :retrying="detailState.kind === 'loading'" :login-url="loginUrl"
            :is-catalog-admin="isCatalogAdmin" @retry="loadProduct" @start-checkout="openCheckout"
            @back-to-catalog="navigateTo('billing')" @open-admin="editProduct" />
          <AdminCatalogView v-else-if="page.kind === 'admin_catalog'" :login-url="loginUrl" />
          <AdminStorageCheck v-else-if="page.kind === 'admin_storage'" :login-url="loginUrl" />
          <BillingSection
            v-else-if="activeSection === 'billing'"
            :session-state="sessionState"
            :catalog-state="catalogState"
            :orders-state="ordersState"
            :usage-state="usageState"
            :entitlements-state="entitlementsState"
            :retrying="refreshing"
            :login-url="BILLING_LOGIN_URL"
            :checkout-return-notice="checkoutReturnNotice"
            @navigate="navigateTo"
            @retry-catalog="loadCatalog"
            @retry-orders="loadOrders"
            @refresh-all="refreshAll(true)"
            @dismiss-return-notice="checkoutReturnNotice = null"
            @start-checkout="openCheckout"
            @open-product="openProduct"
          />

          <template v-else-if="activeSection === 'orders'">
            <button v-if="showPortal" class="ui-button-secondary" type="button" :disabled="openingPortal" @click="openPortal">
              <CreditCard :size="18" aria-hidden="true" /> {{ openingPortal ? 'Opening Stripe…' : 'Manage payment methods and invoices' }}
            </button>
            <p v-if="portalError" role="alert">Stripe could not open your billing portal. Please try again.</p>
            <OrdersSection :state="ordersState" :retrying="refreshing" :login-url="buildLoginUrl('orders')" @retry="loadOrders" />
          </template>

          <UsageSection
            v-else-if="activeSection === 'usage'"
            :state="usageState"
            :retrying="refreshing"
            :login-url="buildLoginUrl('usage')"
            @retry="loadUsage"
          />

          <EntitlementsSection
            v-else-if="activeSection === 'entitlements'"
            :state="entitlementsState"
            :retrying="refreshing"
            :login-url="buildLoginUrl('entitlements')"
            @retry="loadEntitlements"
          />

          <NotificationsSection
            v-else
            :notifications-state="notificationsState"
            :preferences-state="preferencesState"
            :retrying="refreshing"
            :login-url="buildLoginUrl('notifications')"
            @retry-notifications="loadNotifications"
            @retry-preferences="loadPreferences"
          />
        </div>
      </main>

      <footer class="billing-footer">
        <span>Aryuki Billing · Live API data only</span>
        <div class="footer-links">
          <a href="/user/docs">User Docs</a>
          <a href="/dev/docs">Developer Docs</a>
          <a :href="ACCOUNT_LOGIN_URL" rel="noopener noreferrer">accounts.aryuki.com</a>
          <button
            type="button"
            class="footer-link-btn"
            @click="showDiagnostics = true"
          >
            API Status
          </button>
        </div>
      </footer>
    </div>
  </div>

  <CheckoutDialog
    :open="checkoutItem !== null"
    :item="checkoutItem"
    :quantity="checkoutQuantity"
    :submitting="checkoutSubmitting"
    :operation-id="activeOperationId"
    :result="checkoutResult"
    :login-url="loginUrl"
    @close="closeCheckout"
    @update:quantity="handleCheckoutQuantityChange"
    @submit="submitCheckout"
  />

  <AppDialog
    :open="showDiagnostics"
    title="Billing API Endpoint Status"
    title-id="api-diagnostics-title"
    @close="showDiagnostics = false"
  >
    <p>
      This shell reads exclusively from live Billing API routes and never displays placeholder balances, fabricated orders, or simulated checkout states.
    </p>
    <div class="grouped-list">
      <div v-for="entry in diagnostics" :key="entry.id" class="list-row">
        <div class="list-row-main">
          <p class="list-row-title">{{ entry.label }}</p>
          <p class="list-row-sub mono">GET {{ entry.endpoint }}</p>
        </div>
        <div class="list-row-meta">
          <span
            class="status-pill mono"
            :class="{
              'status-pill--success': entry.state.kind === 'ready',
              'status-pill--warning':
                entry.state.kind === 'not_enabled' ||
                entry.state.kind === 'unavailable' ||
                entry.state.kind === 'forbidden',
              'status-pill--danger': entry.state.kind === 'error',
            }"
          >
            {{ diagnosticLabel(entry.state) }}
          </span>
        </div>
      </div>
    </div>

    <template #actions>
      <button
        type="button"
        class="ui-button-secondary"
        :disabled="refreshing"
        @click="refreshAll(true)"
      >
        <RefreshCw :size="15" :stroke-width="1.75" :class="{ 'spin-icon': refreshing }" aria-hidden="true" />
        <span>Re-check all</span>
      </button>
      <button
        type="button"
        class="ui-button-primary"
        autofocus
        @click="showDiagnostics = false"
      >
        Close
      </button>
    </template>
  </AppDialog>
</template>
