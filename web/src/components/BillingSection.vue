<script setup lang="ts">
import { computed } from 'vue';
import {
  BookOpen,
  ChevronRight,
  CreditCard,
  ExternalLink,
  Gauge,
  Info,
  LayoutGrid,
  LogIn,
  Receipt,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  X,
} from '@lucide/vue';
import type {
  CatalogItem,
  CatalogResponse,
  EntitlementsResponse,
  NavSection,
  OrdersResponse,
  ResourceState,
  SessionResponse,
  UsageSummary,
} from '../lib/api-types';
import {
  ACCOUNT_LOGIN_URL,
  buildProductPath,
  formatMoney,
} from '../lib/billing-api';
import OrdersSection from './OrdersSection.vue';
import StateCard from './StateCard.vue';

const props = defineProps<{
  sessionState: ResourceState<SessionResponse>;
  catalogState: ResourceState<CatalogResponse>;
  ordersState: ResourceState<OrdersResponse>;
  usageState: ResourceState<UsageSummary>;
  entitlementsState: ResourceState<EntitlementsResponse>;
  retrying: boolean;
  loginUrl: string;
  checkoutReturnNotice: 'returned' | 'canceled' | null;
}>();

const emit = defineEmits<{
  navigate: [section: NavSection];
  openProduct: [productId: string];
  retryCatalog: [];
  retryOrders: [];
  refreshAll: [];
  dismissReturnNotice: [];
  startCheckout: [item: CatalogItem];
}>();

function canOpenDetail(item: CatalogItem): boolean {
  return Boolean(item.detailAvailable && item.productId);
}

const isAuthenticated = computed(
  () => props.sessionState.kind === 'ready' && props.sessionState.data.authenticated,
);

const isClearlySignedOut = computed(
  () =>
    props.sessionState.kind === 'unauthenticated' ||
    (props.sessionState.kind === 'ready' && !props.sessionState.data.authenticated),
);

function summarizeNonReady(state: ResourceState<unknown>): { value: string; meta: string } {
  switch (state.kind) {
    case 'loading':
      return { value: 'Loading…', meta: '' };
    case 'unauthenticated':
      return { value: 'Sign in', meta: 'Sign in to see your account' };
    case 'forbidden':
      return { value: 'Not available', meta: 'Not available for this account' };
    case 'not_enabled':
      return { value: 'Coming soon', meta: 'Not available yet' };
    case 'unavailable':
    case 'error':
      return { value: 'Unavailable', meta: 'Please try again shortly' };
    default:
      return { value: 'Ready', meta: '' };
  }
}

function offerLabel(value: string | null | undefined): string {
  const labels: Record<string, string> = {
    lifetime_access: 'Lifetime access', lifetime: 'Lifetime', subscription: 'Subscription', free: 'Free',
    restricted: 'Invitation only', credits: 'AI credits', extra_credits: 'AI credits', storage: 'Storage',
    subscription_plan: 'Subscription', credit_pack: 'AI credits',
  };
  return value ? labels[value] ?? value.replaceAll('_', ' ') : '';
}

const catalogSummary = computed(() => {
  if (props.catalogState.kind === 'ready') {
    const count = props.catalogState.data.items.length;
    return {
      value: `${count} ${count === 1 ? 'item' : 'items'}`,
      meta: count === 0 ? 'Nothing on sale yet' : 'Available to buy',
    };
  }
  return summarizeNonReady(props.catalogState);
});

const ordersSummary = computed(() => {
  if (props.ordersState.kind === 'ready') {
    const count = props.ordersState.data.items.length;
    return {
      value: `${count} ${count === 1 ? 'order' : 'orders'}`,
      meta: count === 0 ? 'No purchases yet' : 'Your purchases',
    };
  }
  return summarizeNonReady(props.ordersState);
});

const usageSummary = computed(() => {
  if (props.usageState.kind === 'ready') {
    const data = props.usageState.data;
    if (data.session.included === false && data.weekly.included === false) {
      return { value: 'No AI allowance', meta: 'Not included in your plan' };
    }
    return {
      value: `${data.session.remaining_percent}% / ${data.weekly.remaining_percent}%`,
      meta: 'Left in your 5-hour and weekly windows',
    };
  }
  return summarizeNonReady(props.usageState);
});

const entitlementsSummary = computed(() => {
  if (props.entitlementsState.kind === 'ready') {
    const activeCount = props.entitlementsState.data.items.filter((item) => item.access).length;
    return {
      value: `${activeCount} active`,
      meta: activeCount === 1 ? 'App you can use' : 'Apps you can use',
    };
  }
  return summarizeNonReady(props.entitlementsState);
});
</script>

<template>
  <div class="section-stack">
    <section
      v-if="checkoutReturnNotice"
      class="inline-notice inline-notice--info"
      role="status"
      aria-live="polite"
    >
      <div class="inline-notice-row">
        <div class="inline-notice-copy">
          <div class="inline-notice-head">
            <Info :size="16" :stroke-width="1.75" aria-hidden="true" />
            <strong>
              {{
                checkoutReturnNotice === 'canceled'
                  ? 'Stripe Checkout was canceled'
                  : 'Returned from Stripe Checkout'
              }}
            </strong>
          </div>
          <p class="inline-notice-body">
            {{
              checkoutReturnNotice === 'canceled'
                ? 'No payment was finalized during that checkout attempt. Your live order table below reflects the current server state.'
                : 'Order status and entitlements update only after the Billing service confirms Stripe payment completion. Refresh to check live status.'
            }}
          </p>
        </div>
        <div class="inline-notice-actions">
          <button
            type="button"
            class="ui-button-secondary"
            :disabled="retrying"
            @click="emit('refreshAll')"
          >
            <RefreshCw :size="15" :stroke-width="1.75" :class="{ 'spin-icon': retrying }" aria-hidden="true" />
            <span>Check live status</span>
          </button>
          <button
            type="button"
            class="ui-icon-button"
            aria-label="Dismiss notice"
            @click="emit('dismissReturnNotice')"
          >
            <X :size="16" :stroke-width="1.75" aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>

    <section aria-label="Account summary">
      <div class="summary-grid">
        <button type="button" class="summary-card" @click="emit('navigate', 'billing')">
          <div class="summary-card-top">
            <span>Store</span>
            <CreditCard :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <p class="summary-card-value tabular">{{ catalogSummary.value }}</p>
          <p class="summary-card-meta">{{ catalogSummary.meta }}</p>
        </button>

        <button type="button" class="summary-card" @click="emit('navigate', 'orders')">
          <div class="summary-card-top">
            <span>Orders</span>
            <Receipt :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <p class="summary-card-value tabular">{{ ordersSummary.value }}</p>
          <p class="summary-card-meta">{{ ordersSummary.meta }}</p>
        </button>

        <button type="button" class="summary-card" @click="emit('navigate', 'usage')">
          <div class="summary-card-top">
            <span>Plan usage</span>
            <Gauge :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <p class="summary-card-value tabular">{{ usageSummary.value }}</p>
          <p class="summary-card-meta">{{ usageSummary.meta }}</p>
        </button>

        <button type="button" class="summary-card" @click="emit('navigate', 'entitlements')">
          <div class="summary-card-top">
            <span>My Apps</span>
            <LayoutGrid :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <p class="summary-card-value tabular">{{ entitlementsSummary.value }}</p>
          <p class="summary-card-meta">{{ entitlementsSummary.meta }}</p>
        </button>
      </div>
    </section>

    <section aria-labelledby="catalog-heading">
      <div class="section-head">
        <div>
          <h2 id="catalog-heading" class="section-heading">Store</h2>
          <p class="section-sub">Apps and plans you can buy. Payment is handled securely by Stripe.</p>
        </div>
      </div>

      <StateCard
        v-if="catalogState.kind !== 'ready'"
        :state="catalogState"
        :login-url="loginUrl"
        :retrying="retrying"
        doc-href="/user/docs/payments.html"
        doc-label="Purchases & billing docs"
        @retry="emit('retryCatalog')"
      />

      <StateCard
        v-else-if="catalogState.data.items.length === 0"
        mode="empty"
        :login-url="loginUrl"
        title="Nothing on sale yet"
        description="Apps, plans and AI credit packs will appear here when they go on sale."
        doc-href="/user/docs/payments.html"
        doc-label="Read purchasing guide"
      />

      <div v-else class="catalog-grid">
        <article
          v-for="item in catalogState.data.items"
          :key="item.id"
          class="ui-card catalog-card"
        >
          <a
            v-if="item.listingImageUrl && canOpenDetail(item)"
            class="catalog-card-media-link"
            :href="buildProductPath(item.productId!)"
            :aria-label="`View details for ${item.name}`"
            @click.prevent="emit('openProduct', item.productId!)"
          >
            <img
              class="catalog-card-media"
              :src="item.listingImageUrl"
              alt=""
              loading="lazy"
              decoding="async"
            />
          </a>
          <div
            v-else-if="item.listingImageUrl"
            class="catalog-card-media-frame"
          >
            <img
              class="catalog-card-media"
              :src="item.listingImageUrl"
              :alt="item.name"
              loading="lazy"
              decoding="async"
            />
          </div>

          <div class="catalog-card-body">
            <div class="catalog-card-head">
              <h3 class="section-heading">
                <a
                  v-if="canOpenDetail(item)"
                  class="catalog-title-link"
                  :href="buildProductPath(item.productId!)"
                  @click.prevent="emit('openProduct', item.productId!)"
                >
                  {{ item.name }}
                </a>
                <template v-else>{{ item.name }}</template>
              </h3>
              <div v-if="item.listingBadge || item.status" class="catalog-card-badges">
                <span v-if="item.listingBadge" class="status-pill status-pill--primary">
                  {{ item.listingBadge }}
                </span>
                <span v-if="item.status" class="status-pill">{{ item.status }}</span>
              </div>
            </div>
            <p v-if="item.description" class="catalog-card-summary">{{ item.description }}</p>

            <div class="state-meta-row">
              <span v-if="item.kind || item.accessModel" class="status-pill status-pill--primary">{{ offerLabel(item.kind || item.accessModel) }}</span>
            </div>
          </div>

          <div class="catalog-footer">
            <p class="catalog-price tabular">
              <template v-if="formatMoney(item.unitAmount, item.currency)">
                {{ formatMoney(item.unitAmount, item.currency) }}
                <span v-if="item.interval" class="catalog-interval">/ {{ item.interval }}</span>
              </template>
              <template v-else>
                <span class="catalog-interval">Price shown at checkout</span>
              </template>
            </p>

            <div class="catalog-actions">
              <a
                v-if="canOpenDetail(item)"
                class="ui-button-secondary"
                :href="buildProductPath(item.productId!)"
                @click.prevent="emit('openProduct', item.productId!)"
              >
                <span>Details</span>
                <ChevronRight :size="15" :stroke-width="1.75" aria-hidden="true" />
              </a>

              <span v-if="!item.priceCode" class="status-pill">Not purchasable online</span>
              <a
                v-else-if="isClearlySignedOut"
                class="ui-button-primary"
                :href="loginUrl"
              >
                <LogIn :size="16" :stroke-width="1.75" aria-hidden="true" />
                <span>Sign in to buy</span>
              </a>
              <button
                v-else-if="sessionState.kind === 'loading'"
                type="button"
                class="ui-button-secondary"
                disabled
              >
                Checking session…
              </button>
              <button
                v-else
                type="button"
                class="ui-button-primary"
                @click="emit('startCheckout', item)"
              >
                <ShoppingBag :size="16" :stroke-width="1.75" aria-hidden="true" />
                <span>Checkout</span>
              </button>
            </div>
          </div>
        </article>
      </div>
    </section>

    <OrdersSection
      :state="ordersState"
      :retrying="retrying"
      :login-url="loginUrl"
      compact
      @retry="emit('retryOrders')"
      @view-all="emit('navigate', 'orders')"
    />

    <section aria-labelledby="resources-heading">
      <div class="section-head">
        <div>
          <h2 id="resources-heading" class="section-heading">Account and help</h2>
          <p class="section-sub">Manage your Aryuki account or read the guides.</p>
        </div>
      </div>

      <div class="resource-grid">
        <a v-if="!isAuthenticated" class="resource-card" :href="loginUrl">
          <div class="resource-card-head">
            <ShieldCheck :size="18" :stroke-width="1.75" aria-hidden="true" />
            <ChevronRight :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <div>
            <h3 class="resource-card-title">Sign in with your Aryuki account</h3>
            <p class="resource-card-desc">See your orders, usage and Apps, and buy securely.</p>
          </div>
        </a>

        <a v-else class="resource-card" :href="ACCOUNT_LOGIN_URL" rel="noopener noreferrer">
          <div class="resource-card-head">
            <ShieldCheck :size="18" :stroke-width="1.75" aria-hidden="true" />
            <ExternalLink :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <div>
            <h3 class="resource-card-title">Manage your Aryuki account</h3>
            <p class="resource-card-desc">Profile, sign-in devices and security settings.</p>
          </div>
        </a>

        <a class="resource-card" href="/user/docs">
          <div class="resource-card-head">
            <BookOpen :size="18" :stroke-width="1.75" aria-hidden="true" />
            <ChevronRight :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <div>
            <h3 class="resource-card-title">User guide</h3>
            <p class="resource-card-desc">Usage windows, AI credits, storage, purchases and gifts.</p>
          </div>
        </a>
      </div>
    </section>
  </div>
</template>
