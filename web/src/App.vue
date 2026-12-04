<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import {
  Activity,
  Bell,
  BookOpen,
  Code2,
  CreditCard,
  ExternalLink,
  Gauge,
  LayoutGrid,
  LogIn,
  RefreshCw,
} from '@lucide/vue';
import type {
  CatalogResponse,
  EndpointDiagnostic,
  EntitlementsResponse,
  NavSection,
  NotificationPreferencesResponse,
  NotificationsResponse,
  ResourceState,
  UsageSummary,
} from './lib/api-types';
import {
  ACCOUNT_LOGIN_URL,
  BILLING_ENDPOINTS,
  fetchResource,
  parseCatalogResponse,
  parseEntitlementsResponse,
  parseNotificationPreferencesResponse,
  parseNotificationsResponse,
  parseUsageResponse,
} from './lib/billing-api';
import { useThemeMode } from './lib/theme';
import AppDialog from './components/AppDialog.vue';
import BillingSection from './components/BillingSection.vue';
import EntitlementsSection from './components/EntitlementsSection.vue';
import NotificationsSection from './components/NotificationsSection.vue';
import ThemeToggle from './components/ThemeToggle.vue';
import UsageSection from './components/UsageSection.vue';

const VALID_SECTIONS: NavSection[] = ['billing', 'usage', 'entitlements', 'notifications'];

const SECTION_META: Record<
  NavSection,
  { label: string; eyebrow: string; title: string; description: string }
> = {
  billing: {
    label: 'Billing',
    eyebrow: 'Billing Workspace',
    title: 'Plans, catalog, and billing status',
    description:
      'Review live offers from the billing catalog, check account service availability, or open customer and developer documentation.',
  },
  usage: {
    label: 'Usage',
    eyebrow: 'Plan & Quotas',
    title: 'Usage windows and AI credits',
    description:
      'Track your 5-hour session and 7-day weekly remaining percentages separately from purchased Extra AI Credits and storage.',
  },
  entitlements: {
    label: 'Entitlements',
    eyebrow: 'App Access',
    title: 'Application entitlements',
    description:
      'Inspect active subscriptions, permanent one-time app grants, and access sources attached to your Aryuki account.',
  },
  notifications: {
    label: 'Notifications',
    eyebrow: 'Message Center',
    title: 'Billing notifications and preferences',
    description:
      'Read billing, quota, storage, and app release messages alongside your active notification delivery preferences.',
  },
};

const NAV_ITEMS = [
  { id: 'billing' as const, label: 'Billing', icon: CreditCard },
  { id: 'usage' as const, label: 'Usage', icon: Gauge },
  { id: 'entitlements' as const, label: 'Entitlements', icon: LayoutGrid },
  { id: 'notifications' as const, label: 'Notifications', icon: Bell },
];

const { theme, setTheme } = useThemeMode();

function parseHashSection(): NavSection {
  if (typeof window === 'undefined') return 'billing';
  const cleaned = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
  return (VALID_SECTIONS as string[]).includes(cleaned) ? (cleaned as NavSection) : 'billing';
}

const activeSection = ref<NavSection>(parseHashSection());
const refreshing = ref(false);
const statusAnnouncement = ref('');
const showDiagnostics = ref(false);

const catalogState = ref<ResourceState<CatalogResponse>>({ kind: 'loading' });
const usageState = ref<ResourceState<UsageSummary>>({ kind: 'loading' });
const entitlementsState = ref<ResourceState<EntitlementsResponse>>({ kind: 'loading' });
const notificationsState = ref<ResourceState<NotificationsResponse>>({ kind: 'loading' });
const preferencesState = ref<ResourceState<NotificationPreferencesResponse>>({ kind: 'loading' });

const currentMeta = computed(() => SECTION_META[activeSection.value]);

const unreadCount = computed(() =>
  notificationsState.value.kind === 'ready' ? notificationsState.value.data.unread_count : 0,
);

const diagnostics = computed<EndpointDiagnostic[]>(() => [
  {
    id: 'catalog',
    label: 'Public Catalog',
    endpoint: BILLING_ENDPOINTS.catalog,
    requiresAuth: false,
    state: catalogState.value,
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
    case 'not_enabled':
      return `HTTP ${state.status} · Not enabled`;
    case 'unavailable':
      return `HTTP ${state.status} · Unavailable`;
    case 'error':
      return state.status ? `HTTP ${state.status} · Error` : state.code ?? 'Network error';
  }
}

async function loadCatalog() {
  catalogState.value = { kind: 'loading' };
  catalogState.value = await fetchResource(BILLING_ENDPOINTS.catalog, parseCatalogResponse);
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
    loadCatalog(),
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

function navigateTo(section: NavSection) {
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
  void refreshAll(false);
});

onUnmounted(() => {
  window.removeEventListener('hashchange', handleHashChange);
});
</script>

<template>
  <a class="skip-link" href="#main-content">Skip to main content</a>

  <div class="billing-shell">
    <aside class="ui-shell-sidebar" aria-label="Workspace sidebar">
      <div class="brand-header">
        <a
          class="brand-link"
          href="#billing"
          @click.prevent="navigateTo('billing')"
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
        <nav class="nav-list" aria-label="Primary billing navigation">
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
        <p class="nav-section-label">Documentation &amp; Account</p>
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
        <a
          class="sidebar-link"
          :href="ACCOUNT_LOGIN_URL"
          rel="noopener noreferrer"
        >
          <span class="sidebar-link-lead">
            <LogIn :size="16" :stroke-width="1.75" aria-hidden="true" />
            <span>Account Sign In</span>
          </span>
          <ExternalLink :size="14" :stroke-width="1.75" aria-hidden="true" />
        </a>
      </div>
    </aside>

    <div class="billing-main">
      <main id="main-content" tabindex="-1" class="billing-container">
        <header class="ui-page-header">
          <div class="header-copy">
            <div class="eyebrow-pill">
              <Activity :size="14" :stroke-width="1.75" aria-hidden="true" />
              <span>{{ currentMeta.eyebrow }}</span>
            </div>
            <h1 class="page-title">{{ currentMeta.title }}</h1>
            <p class="page-description">{{ currentMeta.description }}</p>
          </div>

          <div class="header-actions">
            <ThemeToggle :theme="theme" @change="setTheme" />
            <button
              type="button"
              class="ui-button-secondary"
              :disabled="refreshing"
              aria-label="Refresh live billing data"
              @click="refreshAll(true)"
            >
              <RefreshCw
                :size="16"
                :stroke-width="1.75"
                :class="{ 'spin-icon': refreshing }"
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
            <a
              class="ui-button-primary"
              :href="ACCOUNT_LOGIN_URL"
              rel="noopener noreferrer"
            >
              <LogIn :size="16" :stroke-width="1.75" aria-hidden="true" />
              <span>Sign In</span>
            </a>
          </div>
        </header>

        <p class="sr-only" role="status" aria-live="polite">{{ statusAnnouncement }}</p>

        <div :key="activeSection" class="section-panel">
          <BillingSection
            v-if="activeSection === 'billing'"
            :catalog-state="catalogState"
            :usage-state="usageState"
            :entitlements-state="entitlementsState"
            :notifications-state="notificationsState"
            :retrying="refreshing"
            @navigate="navigateTo"
            @retry-catalog="loadCatalog"
          />

          <UsageSection
            v-else-if="activeSection === 'usage'"
            :state="usageState"
            :retrying="refreshing"
            @retry="loadUsage"
          />

          <EntitlementsSection
            v-else-if="activeSection === 'entitlements'"
            :state="entitlementsState"
            :retrying="refreshing"
            @retry="loadEntitlements"
          />

          <NotificationsSection
            v-else
            :notifications-state="notificationsState"
            :preferences-state="preferencesState"
            :retrying="refreshing"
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

  <AppDialog
    :open="showDiagnostics"
    title="Billing API Endpoint Status"
    title-id="api-diagnostics-title"
    @close="showDiagnostics = false"
  >
    <p>
      This shell reads exclusively from live Billing API routes and never displays placeholder balances or fabricated records.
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
                entry.state.kind === 'not_enabled' || entry.state.kind === 'unavailable',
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
