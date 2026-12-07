<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Receipt, RotateCcw, Search } from '@lucide/vue';
import { hasScope } from '../../lib/session';
import { dateTime, money, relative } from '../../lib/format';
import { people, personName, personSub, resolvePeople } from '../../lib/people';
import { useResource } from '../../lib/resource';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiSelect from '../../components/ui/UiSelect.vue';
import CopyText from '../../components/ui/CopyText.vue';

type Order = { order_id: string; user_uuid: string; app_id: string; product_id: string; product_name: string | null; price_code: string; currency: string; unit_amount: number;
  checkout_state: string; payment_status: string; fulfillment_status: string; stripe_mode: string; created_at: number; updated_at: number; order_kind: string;
  refunded_amount: number; open_refund_requests: number; disputes: number };
const payment = ref<'' | 'paid' | 'unpaid' | 'failed'>('');
const orders = useResource<{ items: Order[] }>(() => '/v1/admin/orders' + (payment.value ? '?payment_status=' + payment.value : ''));
const query = ref('');
const kind = ref<'' | 'lifetime' | 'subscription'>('');
const selected = ref<Order | null>(null);
const rows = computed(() => {
  const q = query.value.trim().toLowerCase();
  return (orders.data.value?.items ?? []).filter(order => (!kind.value || order.order_kind === kind.value)
    && (!q || [order.order_id, order.product_name, order.app_id, personName(order.user_uuid), people.get(order.user_uuid)?.email].some(v => v?.toLowerCase().includes(q))));
});
const refundable = (order: Order) => order.payment_status === 'paid' && order.order_kind !== 'subscription' && order.refunded_amount < order.unit_amount && !order.open_refund_requests && !order.disputes;
const paymentLabel = (order: Order) => order.refunded_amount >= order.unit_amount && order.refunded_amount > 0 ? 'refunded' : order.refunded_amount > 0 ? 'partially_refunded' : order.payment_status;
const checkoutText: Record<string, string> = { pending: 'Created, not yet sent to Stripe', dispatching: 'Being sent to Stripe', unknown: 'Stripe state unknown — reconciliation will check', open: 'Customer is on the Stripe page or left it', held: 'Held', complete: 'Stripe checkout completed', expired: 'Expired without payment' };
watch(payment, () => { void orders.load(); });
onMounted(async () => {
  await orders.load();
  resolvePeople((orders.data.value?.items ?? []).map(order => order.user_uuid));
  const wanted = new URLSearchParams(location.search).get('order');
  if (wanted) selected.value = orders.data.value?.items.find(order => order.order_id === wanted) ?? null;
});
</script>

<template>
  <PageHeader title="Orders" description="Every checkout with its Stripe payment state and delivery. Pending payments are not paid; unknown states are checked by reconciliation." />
  <div class="toolbar">
    <label class="search"><span class="sr-only">Search orders</span><Search :size="16" aria-hidden="true" /><input v-model="query" class="input" type="search" placeholder="Search customer, item or order number"></label>
    <div style="width:12rem"><UiSelect v-model="payment" label="Payment status" :options="[{ value: '', label: 'Any payment status' }, { value: 'paid', label: 'Paid' }, { value: 'unpaid', label: 'Not paid' }, { value: 'failed', label: 'Failed' }]" /></div>
    <div style="width:11rem"><UiSelect v-model="kind" label="Order type" :options="[{ value: '', label: 'Any type' }, { value: 'lifetime', label: 'Lifetime' }, { value: 'subscription', label: 'Subscription' }]" /></div>
    <span v-if="orders.fetchedAt.value" class="freshness" style="margin-left:auto">{{ orders.state.value === 'refreshing' ? 'Refreshing…' : 'Updated ' + relative(orders.fetchedAt.value) }}</span>
  </div>
  <StateView :state="orders.state.value" :error="orders.error.value" :has-data="!!orders.data.value" label="orders" @retry="orders.load">
    <EmptyState v-if="!orders.data.value?.items.length" :icon="Receipt" :title="payment ? 'No orders with this payment status' : 'No orders yet'" :description="payment ? 'Try another filter.' : 'Orders appear when customers start a checkout in the store.'" />
    <EmptyState v-else-if="!rows.length" title="No orders match" description="Clear the search or change the filters." />
    <div v-else class="table-wrap"><table class="table">
      <caption class="sr-only">Orders, newest first (latest 100)</caption>
      <thead><tr><th>Customer</th><th>Item</th><th class="num">Amount</th><th>Payment</th><th>Delivery</th><th>Created</th></tr></thead>
      <tbody><tr v-for="order in rows" :key="order.order_id" :class="{ 'is-selected': selected?.order_id === order.order_id }">
        <td><button type="button" class="row-button" @click="selected = order"><span>{{ personName(order.user_uuid) }}</span><span class="subtle-text">{{ personSub(order.user_uuid) }}</span></button></td>
        <td><div class="cell-main"><span>{{ order.product_name ?? order.app_id }}</span><span>{{ order.order_kind === 'subscription' ? 'Subscription' : 'Lifetime' }}</span></div></td>
        <td class="num">{{ money(order.unit_amount, order.currency) }}<div v-if="order.refunded_amount" class="subtle-text">−{{ money(order.refunded_amount, order.currency) }}</div></td>
        <td><StatusBadge :status="paymentLabel(order)" /></td>
        <td><StatusBadge :status="order.payment_status === 'paid' ? order.fulfillment_status : order.checkout_state" /></td>
        <td class="nowrap subtle-text">{{ dateTime(order.created_at) }}</td>
      </tr></tbody></table>
      <div class="table-foot"><span>Showing {{ rows.length }} of {{ orders.data.value.items.length }} (latest 100 orders)</span></div>
    </div>
  </StateView>

  <UiDrawer :open="!!selected" :title="selected?.product_name ?? 'Order'" description="Order details" @close="selected = null">
    <template v-if="selected">
      <div class="row"><StatusBadge :status="paymentLabel(selected)" /><StatusBadge :status="selected.fulfillment_status" /></div>
      <div class="subtle-box">
        <div class="kv-row"><span>Customer</span><a :href="'/dash/users?user=' + encodeURIComponent(selected.user_uuid)">{{ personName(selected.user_uuid) }}</a></div>
        <div class="kv-row"><span>Amount</span><strong class="tabular">{{ money(selected.unit_amount, selected.currency) }}</strong></div>
        <div class="kv-row"><span>Refunded</span><span class="tabular">{{ money(selected.refunded_amount, selected.currency) }}</span></div>
        <div class="kv-row"><span>Checkout</span><span style="text-align:right">{{ checkoutText[selected.checkout_state] ?? selected.checkout_state }}</span></div>
        <div class="kv-row"><span>Type</span><span>{{ selected.order_kind === 'subscription' ? 'Subscription' : 'Lifetime purchase' }} · Stripe {{ selected.stripe_mode }} mode</span></div>
        <div class="kv-row"><span>Created</span><span>{{ dateTime(selected.created_at) }}</span></div>
        <div class="kv-row"><span>Last change</span><span>{{ dateTime(selected.updated_at) }}</span></div>
        <div class="kv-row"><span>Order number</span><CopyText :value="selected.order_id" label="Copy order number" /></div>
      </div>
      <p v-if="selected.open_refund_requests" class="callout" data-tone="warning">A refund for this order is waiting for Stripe confirmation. Don’t issue another one.</p>
      <p v-if="selected.disputes" class="callout" data-tone="danger">This order has a payment dispute. Refunds are blocked until it is resolved in Stripe. <a href="/dash/disputes">View disputes</a></p>
      <p v-if="selected.order_kind === 'subscription'" class="subtle-text">Subscription payments are refunded in the Stripe dashboard; cancellation is handled by the customer portal.</p>
    </template>
    <template #footer>
      <a v-if="selected && hasScope('payments:refund') && refundable(selected)" class="btn btn-primary" :href="'/dash/refunds?order=' + encodeURIComponent(selected.order_id)"><RotateCcw :size="15" aria-hidden="true" />Issue a refund</a>
      <button type="button" class="btn btn-secondary" @click="selected = null">Close</button>
    </template>
  </UiDrawer>
</template>
