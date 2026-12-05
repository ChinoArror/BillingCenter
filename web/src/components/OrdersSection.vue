<script setup lang="ts">
import { computed, ref } from 'vue';
import { ChevronRight } from '@lucide/vue';
import type { OrdersResponse, ResourceState } from '../lib/api-types';
import {
  BILLING_ENDPOINTS,
  BILLING_LOGIN_URL,
  classifyOrderStatusTone,
  formatDateTime,
  formatMoney,
  formatOrderStatus,
} from '../lib/billing-api';
import StateCard from './StateCard.vue';

const props = withDefaults(
  defineProps<{
    state: ResourceState<OrdersResponse>;
    retrying: boolean;
    loginUrl?: string;
    compact?: boolean;
  }>(),
  {
    loginUrl: BILLING_LOGIN_URL,
    compact: false,
  },
);

const emit = defineEmits<{
  retry: [];
  viewAll: [];
}>();

type StatusFilter = 'all' | 'pending' | 'completed' | 'closed';

const STATUS_TABS: Array<{ id: StatusFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'pending', label: 'Open / Pending' },
  { id: 'completed', label: 'Completed' },
  { id: 'closed', label: 'Closed / Failed' },
];

const activeFilter = ref<StatusFilter>('all');
const query = ref('');

const COMPACT_LIMIT = 5;

const filteredItems = computed(() => {
  if (props.state.kind !== 'ready') return [];
  const all = props.state.data.items;
  if (props.compact) {
    return all.slice(0, COMPACT_LIMIT);
  }
  const q = query.value.trim().toLowerCase();
  return all.filter((item) => {
    const tone = classifyOrderStatusTone(item.status);
    if (activeFilter.value === 'pending' && tone !== 'warning') return false;
    if (activeFilter.value === 'completed' && tone !== 'success') return false;
    if (activeFilter.value === 'closed' && tone !== 'danger') return false;
    if (!q) return true;
    return (
      item.order_id.toLowerCase().includes(q) ||
      item.price_code.toLowerCase().includes(q) ||
      item.status.toLowerCase().includes(q) ||
      item.currency.toLowerCase().includes(q)
    );
  });
});

const hasOverflow = computed(
  () => props.compact && props.state.kind === 'ready' && props.state.data.items.length > COMPACT_LIMIT,
);

function statusPillClass(status: string): string {
  const tone = classifyOrderStatusTone(status);
  if (tone === 'success') return 'status-pill--success';
  if (tone === 'warning') return 'status-pill--warning';
  if (tone === 'danger') return 'status-pill--danger';
  return '';
}

function handleTabKeydown(event: KeyboardEvent, index: number) {
  let nextIndex = index;
  if (event.key === 'ArrowRight') nextIndex = (index + 1) % STATUS_TABS.length;
  else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + STATUS_TABS.length) % STATUS_TABS.length;
  else if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = STATUS_TABS.length - 1;
  else return;

  event.preventDefault();
  activeFilter.value = STATUS_TABS[nextIndex].id;
  const tablist = (event.currentTarget as HTMLElement)?.parentElement;
  const nextEl = tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex];
  nextEl?.focus();
}
</script>

<template>
  <section class="section-stack" :aria-labelledby="compact ? 'recent-orders-heading' : undefined">
    <div v-if="compact" class="section-head">
      <div>
        <h2 id="recent-orders-heading" class="section-heading">Orders &amp; Transactions</h2>
        <p class="section-sub">
          Live checkout orders reported by <span class="mono">GET /v1/me/orders</span>.
        </p>
      </div>
      <div class="section-head-actions">
        <span class="status-pill mono">{{ BILLING_ENDPOINTS.orders }}</span>
        <button
          v-if="hasOverflow"
          type="button"
          class="ui-button-ghost"
          @click="emit('viewAll')"
        >
          <span>View all ({{ state.kind === 'ready' ? state.data.items.length : 0 }})</span>
          <ChevronRight :size="15" :stroke-width="1.75" aria-hidden="true" />
        </button>
      </div>
    </div>

    <StateCard
      v-if="state.kind !== 'ready'"
      :state="state"
      :endpoint="BILLING_ENDPOINTS.orders"
      :login-url="loginUrl"
      :retrying="retrying"
      doc-href="/user/docs/payments.html"
      doc-label="Purchases & receipts guide"
      @retry="emit('retry')"
    />

    <StateCard
      v-else-if="state.data.items.length === 0"
      mode="empty"
      :endpoint="BILLING_ENDPOINTS.orders"
      :login-url="loginUrl"
      title="No orders on this account yet"
      description="Live checkout sessions and completed billing transactions returned by /v1/me/orders will appear here once you initiate a purchase."
      doc-href="/user/docs/payments.html"
      doc-label="Purchases & billing docs"
    />

    <template v-else>
      <div v-if="!compact" class="toolbar">
        <div class="field">
          <label for="orders-search">Filter orders</label>
          <input
            id="orders-search"
            v-model="query"
            type="search"
            class="ui-input"
            placeholder="Search by order ID, price code, or status…"
          />
        </div>

        <div class="segmented-tabs" role="tablist" aria-label="Filter orders by status">
          <button
            v-for="(tab, index) in STATUS_TABS"
            :key="tab.id"
            type="button"
            role="tab"
            class="segmented-tab"
            :aria-selected="activeFilter === tab.id"
            :tabindex="activeFilter === tab.id ? 0 : -1"
            @click="activeFilter = tab.id"
            @keydown="handleTabKeydown($event, index)"
          >
            {{ tab.label }}
          </button>
        </div>
      </div>

      <div class="table-wrap" tabindex="0" aria-label="Orders and transactions table">
        <table class="data-table">
          <thead>
            <tr>
              <th scope="col">Order ID</th>
              <th scope="col">Price Code</th>
              <th scope="col">Qty</th>
              <th scope="col">Unit Price</th>
              <th scope="col">Total</th>
              <th scope="col">Status</th>
              <th scope="col">Created</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="order in filteredItems" :key="order.order_id">
              <td class="mono">{{ order.order_id }}</td>
              <td class="mono">{{ order.price_code }}</td>
              <td class="tabular">{{ order.quantity }}</td>
              <td class="tabular">{{ formatMoney(order.unit_amount, order.currency) ?? '—' }}</td>
              <td class="tabular">
                <strong>{{ formatMoney(order.unit_amount * order.quantity, order.currency) ?? '—' }}</strong>
              </td>
              <td>
                <span class="status-pill" :class="statusPillClass(order.status)">
                  {{ formatOrderStatus(order.status) }}
                </span>
              </td>
              <td class="tabular">
                {{ order.created_at ? formatDateTime(order.created_at) : '—' }}
              </td>
            </tr>
            <tr v-if="filteredItems.length === 0">
              <td colspan="7">No orders match the current filter.</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>
