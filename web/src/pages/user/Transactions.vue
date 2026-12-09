<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Info, Receipt, Search } from '@lucide/vue';
import { useResource } from '../../lib/resource';
import { dateTime, money } from '../../lib/format';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import CopyText from '../../components/ui/CopyText.vue';
import StartedCheckouts from '../../components/StartedCheckouts.vue';

defineProps<{ base: string; uuid: string }>();
type Order = { order_id: string; price_code: string; product_name: string | null; app_id: string; order_kind: string; quantity: number; currency: string; unit_amount: number;
  refunded_amount: number; status: string; created_at: string; checkout_state: string; payment_status: string };
const orders = useResource<{ items: Order[] }>(() => '/v1/me/orders');
const query = ref('');
const filter = ref<'all' | 'paid' | 'open' | 'closed'>('all');
const selected = ref<Order | null>(null);
const bucket = (status: string) => ['fulfilled', 'paid', 'partially_refunded', 'review'].includes(status) ? 'paid' : ['open', 'pending', 'held', 'dispatching', 'unknown', 'refund_pending'].includes(status) ? 'open' : 'closed';
const items = computed(() => (orders.data.value?.items ?? []).filter(order => (filter.value === 'all' || bucket(order.status) === filter.value)
  && (!query.value.trim() || [order.product_name, order.app_id, order.order_id].some(v => v?.toLowerCase().includes(query.value.trim().toLowerCase())))));
const explain: Record<string, string> = {
  fulfilled: 'Paid and delivered. Your access is active.',
  paid: 'Paid. Delivery is being completed.',
  review: 'Paid. Delivery needs a quick manual check; you don’t need to do anything.',
  open: 'Checkout was started but not completed. It expires automatically and you were not charged.',
  pending: 'Waiting for Stripe to confirm the payment. This usually takes less than a minute.',
  unknown: 'We are confirming this checkout with Stripe. Don’t pay again; the status updates automatically.',
  failed: 'The payment didn’t go through. You were not charged.',
  unpaid: 'The payment wasn’t completed. You were not charged.',
  expired: 'This checkout expired before payment. You were not charged.',
  refunded: 'Fully refunded to your original payment method. Access from this purchase has ended.',
  partially_refunded: 'Partly refunded to your original payment method. Your access continues.',
  refund_pending: 'A refund is being processed by Stripe.',
};
const hasOpen = computed(() => (orders.data.value?.items ?? []).some(order => ['pending', 'unknown', 'refund_pending'].includes(order.status)));
onMounted(async () => {
  await orders.load();
  const wanted = new URLSearchParams(location.search).get('order');
  if (wanted) selected.value = orders.data.value?.items.find(order => order.order_id === wanted) ?? null;
});
</script>

<template>
  <PageHeader title="Transactions" description="Purchases, what you paid and their payment status. Pending payments are never shown as paid." />
  <StartedCheckouts @changed="orders.load" />
  <div v-if="hasOpen" class="callout"><Info :size="18" aria-hidden="true" /><div class="callout-body"><span>Some payments are still being confirmed by Stripe. Statuses update automatically; please don’t pay twice.</span></div></div>
  <div class="toolbar">
    <label class="search"><span class="sr-only">Search transactions</span><Search :size="16" aria-hidden="true" /><input v-model="query" class="input" type="search" placeholder="Search by item or order number"></label>
    <div class="segmented" role="group" aria-label="Filter by status">
      <button v-for="[id, label] in [['all', 'All'], ['paid', 'Paid'], ['open', 'In progress'], ['closed', 'Closed']]" :key="id" type="button" :aria-pressed="filter === id" @click="filter = id as typeof filter">{{ label }}</button>
    </div>
  </div>
  <StateView :state="orders.state.value" :error="orders.error.value" :has-data="!!orders.data.value" label="transactions" @retry="orders.load">
    <EmptyState v-if="!orders.data.value?.items.length" :icon="Receipt" title="No transactions yet" description="Your purchases and their payment status will appear here."><a class="btn btn-primary" href="/store">Browse the store</a></EmptyState>
    <EmptyState v-else-if="!items.length" title="No transactions match" description="Try a different search or filter." />
    <div v-else class="table-wrap">
      <table class="table">
        <caption class="sr-only">Your transactions</caption>
        <thead><tr><th scope="col">Item</th><th scope="col">Date</th><th scope="col" class="num">Amount</th><th scope="col">Status</th></tr></thead>
        <tbody>
          <tr v-for="order in items" :key="order.order_id">
            <td><button type="button" class="row-button" @click="selected = order"><span>{{ order.product_name ?? order.app_id }}</span><span class="subtle-text">{{ order.order_kind === 'subscription' ? 'Subscription' : 'One-time purchase' }}</span></button></td>
            <td class="nowrap">{{ dateTime(order.created_at) }}</td>
            <td class="num">{{ money(order.unit_amount * order.quantity, order.currency) }}<div v-if="order.refunded_amount" class="subtle-text">−{{ money(order.refunded_amount, order.currency) }} refunded</div></td>
            <td><StatusBadge :status="order.status" /></td>
          </tr>
        </tbody>
      </table>
    </div>
  </StateView>
  <UiDrawer :open="!!selected" :title="selected?.product_name ?? 'Transaction'" description="Purchase details" @close="selected = null">
    <template v-if="selected">
      <StatusBadge :status="selected.status" />
      <p class="muted">{{ explain[selected.status] ?? 'Status: ' + selected.status }}</p>
      <div class="subtle-box">
        <div class="kv-row"><span>Amount</span><strong class="tabular">{{ money(selected.unit_amount * selected.quantity, selected.currency) }}</strong></div>
        <div v-if="selected.refunded_amount" class="kv-row"><span>Refunded</span><span class="tabular">{{ money(selected.refunded_amount, selected.currency) }}</span></div>
        <div class="kv-row"><span>Date</span><span>{{ dateTime(selected.created_at) }}</span></div>
        <div class="kv-row"><span>Type</span><span>{{ selected.order_kind === 'subscription' ? 'Subscription' : 'One-time purchase' }}</span></div>
        <div class="kv-row"><span>Order number</span><CopyText :value="selected.order_id" label="Copy order number" /></div>
      </div>
      <p class="subtle-text">Quote the order number if you contact support. Receipts are emailed by Stripe after payment. <a href="/user/docs/en/payments.html#refunds">Payments and refunds help</a></p>
    </template>
    <template #footer><button type="button" class="btn btn-secondary" @click="selected = null">Close</button></template>
  </UiDrawer>
</template>
