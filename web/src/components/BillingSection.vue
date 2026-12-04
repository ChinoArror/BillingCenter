<script setup lang="ts">
import { computed } from 'vue';
import {
  Bell,
  BookOpen,
  ChevronRight,
  Code2,
  CreditCard,
  ExternalLink,
  Gauge,
  LayoutGrid,
  ShieldCheck,
} from '@lucide/vue';
import type {
  CatalogResponse,
  EntitlementsResponse,
  NavSection,
  NotificationsResponse,
  ResourceState,
  UsageSummary,
} from '../lib/api-types';
import { ACCOUNT_LOGIN_URL, BILLING_ENDPOINTS, formatMoney } from '../lib/billing-api';
import StateCard from './StateCard.vue';

const props = defineProps<{
  catalogState: ResourceState<CatalogResponse>;
  usageState: ResourceState<UsageSummary>;
  entitlementsState: ResourceState<EntitlementsResponse>;
  notificationsState: ResourceState<NotificationsResponse>;
  retrying: boolean;
}>();

const emit = defineEmits<{
  navigate: [section: NavSection];
  retryCatalog: [];
}>();

function summarizeNonReady(state: ResourceState<unknown>): { value: string; meta: string } {
  switch (state.kind) {
    case 'loading':
      return { value: 'Checking…', meta: 'Waiting for live API response' };
    case 'unauthenticated':
      return { value: 'Sign in required', meta: `HTTP ${state.status} · AuthCenter session needed` };
    case 'not_enabled':
      return { value: 'Pending rollout', meta: `HTTP ${state.status} · Route not enabled yet` };
    case 'unavailable':
      return { value: 'Unavailable', meta: `HTTP ${state.status} · Try again shortly` };
    case 'error':
      return { value: 'Unavailable', meta: state.code ?? 'Request failed' };
    default:
      return { value: 'Ready', meta: '' };
  }
}

const catalogSummary = computed(() => {
  if (props.catalogState.kind === 'ready') {
    const count = props.catalogState.data.items.length;
    return {
      value: `${count} ${count === 1 ? 'item' : 'items'}`,
      meta: count === 0 ? 'No products published yet' : 'Live entries from /v1/catalog',
    };
  }
  return summarizeNonReady(props.catalogState);
});

const usageSummary = computed(() => {
  if (props.usageState.kind === 'ready') {
    const data = props.usageState.data;
    return {
      value: `${data.session.remaining_percent}% / ${data.weekly.remaining_percent}%`,
      meta: '5h session & 7d weekly remaining',
    };
  }
  return summarizeNonReady(props.usageState);
});

const entitlementsSummary = computed(() => {
  if (props.entitlementsState.kind === 'ready') {
    const activeCount = props.entitlementsState.data.items.filter((item) => item.access).length;
    return {
      value: `${activeCount} active`,
      meta: `${props.entitlementsState.data.items.length} total app records`,
    };
  }
  return summarizeNonReady(props.entitlementsState);
});

const notificationsSummary = computed(() => {
  if (props.notificationsState.kind === 'ready') {
    const unread = props.notificationsState.data.unread_count;
    return {
      value: `${unread} unread`,
      meta: `${props.notificationsState.data.items.length} total in inbox`,
    };
  }
  return summarizeNonReady(props.notificationsState);
});
</script>

<template>
  <div class="section-stack">
    <section aria-label="Live billing status summary">
      <div class="summary-grid">
        <button type="button" class="summary-card" @click="emit('navigate', 'billing')">
          <div class="summary-card-top">
            <span>Public Catalog</span>
            <CreditCard :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <p class="summary-card-value tabular">{{ catalogSummary.value }}</p>
          <p class="summary-card-meta">{{ catalogSummary.meta }}</p>
        </button>

        <button type="button" class="summary-card" @click="emit('navigate', 'usage')">
          <div class="summary-card-top">
            <span>Plan &amp; Usage</span>
            <Gauge :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <p class="summary-card-value tabular">{{ usageSummary.value }}</p>
          <p class="summary-card-meta">{{ usageSummary.meta }}</p>
        </button>

        <button type="button" class="summary-card" @click="emit('navigate', 'entitlements')">
          <div class="summary-card-top">
            <span>App Entitlements</span>
            <LayoutGrid :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <p class="summary-card-value tabular">{{ entitlementsSummary.value }}</p>
          <p class="summary-card-meta">{{ entitlementsSummary.meta }}</p>
        </button>

        <button type="button" class="summary-card" @click="emit('navigate', 'notifications')">
          <div class="summary-card-top">
            <span>Notifications</span>
            <Bell :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <p class="summary-card-value tabular">{{ notificationsSummary.value }}</p>
          <p class="summary-card-meta">{{ notificationsSummary.meta }}</p>
        </button>
      </div>
    </section>

    <section aria-labelledby="catalog-heading">
      <div class="section-head">
        <div>
          <h2 id="catalog-heading" class="section-heading">Public Billing Catalog</h2>
          <p class="section-sub">
            Live products, plans, and credit packs published by <span class="mono">GET /v1/catalog</span>.
          </p>
        </div>
        <span class="status-pill mono">{{ BILLING_ENDPOINTS.catalog }}</span>
      </div>

      <StateCard
        v-if="catalogState.kind !== 'ready'"
        :state="catalogState"
        :endpoint="BILLING_ENDPOINTS.catalog"
        :retrying="retrying"
        doc-href="/user/docs/payments.html"
        doc-label="Purchases & billing docs"
        @retry="emit('retryCatalog')"
      />

      <StateCard
        v-else-if="catalogState.data.items.length === 0"
        mode="empty"
        :endpoint="BILLING_ENDPOINTS.catalog"
        title="No products published yet"
        description="The live catalog returned an empty item list. Plans, one-time apps, and extra AI credit packs will appear here once operations publishes them. Hosted checkout is not enabled until catalog offers are live."
        doc-href="/user/docs/payments.html"
        doc-label="Read purchasing guide"
      />

      <div v-else class="catalog-grid">
        <article
          v-for="item in catalogState.data.items"
          :key="item.id"
          class="ui-card catalog-card"
        >
          <div>
            <div class="section-head">
              <h3 class="section-heading">{{ item.name }}</h3>
              <span v-if="item.status" class="status-pill">{{ item.status }}</span>
            </div>
            <p v-if="item.description" class="section-sub">{{ item.description }}</p>
          </div>

          <div class="state-meta-row">
            <span v-if="item.kind" class="status-pill status-pill--primary">{{ item.kind }}</span>
            <span v-if="item.accessModel" class="status-pill">{{ item.accessModel }}</span>
            <span v-if="item.appId" class="status-pill mono">{{ item.appId }}</span>
            <span v-if="item.priceCode" class="status-pill mono">{{ item.priceCode }}</span>
          </div>

          <div class="section-head">
            <p class="catalog-price tabular">
              <template v-if="formatMoney(item.unitAmount, item.currency)">
                {{ formatMoney(item.unitAmount, item.currency) }}
                <span v-if="item.interval" class="catalog-interval">/ {{ item.interval }}</span>
              </template>
              <template v-else>
                <span class="catalog-interval">Pricing published at checkout</span>
              </template>
            </p>
            <span class="status-pill">Catalog preview · Checkout pending</span>
          </div>
        </article>
      </div>
    </section>

    <section aria-labelledby="resources-heading">
      <div class="section-head">
        <div>
          <h2 id="resources-heading" class="section-heading">Account &amp; Documentation</h2>
          <p class="section-sub">
            Static zero-JS guides and external Aryuki Account authentication remain directly reachable.
          </p>
        </div>
      </div>

      <div class="resource-grid">
        <a class="resource-card" :href="ACCOUNT_LOGIN_URL" rel="noopener noreferrer">
          <div class="resource-card-head">
            <span class="eyebrow-pill">
              <ShieldCheck :size="14" :stroke-width="1.75" aria-hidden="true" />
              External Auth
            </span>
            <ExternalLink :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <div>
            <h3 class="resource-card-title">Aryuki Account Sign In</h3>
            <p class="resource-card-desc">
              Authenticate at accounts.aryuki.com to access personal usage, entitlements, and notifications.
            </p>
          </div>
        </a>

        <a class="resource-card" href="/user/docs">
          <div class="resource-card-head">
            <span class="eyebrow-pill">
              <BookOpen :size="14" :stroke-width="1.75" aria-hidden="true" />
              /user/docs
            </span>
            <ChevronRight :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <div>
            <h3 class="resource-card-title">User Documentation</h3>
            <p class="resource-card-desc">
              Quota windows, extra AI credits, storage limits, purchases, and gifting rules.
            </p>
          </div>
        </a>

        <a class="resource-card" href="/dev/docs">
          <div class="resource-card-head">
            <span class="eyebrow-pill">
              <Code2 :size="14" :stroke-width="1.75" aria-hidden="true" />
              /dev/docs
            </span>
            <ChevronRight :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <div>
            <h3 class="resource-card-title">Developer Documentation</h3>
            <p class="resource-card-desc">
              SDK installation, Worker Service Bindings, metering, idempotency, and API contracts.
            </p>
          </div>
        </a>
      </div>
    </section>
  </div>
</template>
