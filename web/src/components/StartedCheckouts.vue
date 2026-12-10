<script setup lang="ts">
// Checkouts the customer started but hasn't paid or closed: continue to Stripe's payment page, or cancel.
// Used on the store, in Transactions, and in the checkout dialog when a checkout for the same App already exists.
import { onMounted, ref } from 'vue';
import { CreditCard, X } from '@lucide/vue';
import type { StartedCheckout } from '../lib/api-types';
import { actOnStartedCheckout, listStartedCheckouts } from '../lib/billing-api';
import { money, dateTime } from '../lib/format';
import { toast } from '../lib/toast';

const props = withDefaults(defineProps<{ orderId?: string | null; compact?: boolean }>(), { orderId: null, compact: false });
const emit = defineEmits<{ changed: [] }>();
const items = ref<StartedCheckout[]>([]);
const busy = ref<string | null>(null);
const problem = ref<Record<string, string>>({});
async function load() {
  const all = await listStartedCheckouts();
  items.value = props.orderId ? all.filter(item => item.order_id === props.orderId) : all;
}
async function act(item: StartedCheckout, action: 'continue' | 'cancel') {
  if (busy.value) return;
  busy.value = item.order_id + action; problem.value = { ...problem.value, [item.order_id]: '' };
  const result = await actOnStartedCheckout(item.order_id, action);
  if (result.kind === 'redirect') { window.location.assign(result.url); return; }
  busy.value = null;
  if (result.kind === 'error') { problem.value = { ...problem.value, [item.order_id]: result.message }; await load(); return; }
  if (result.state === 'paid') toast('This checkout was already paid. Your purchase appears in Transactions once Stripe confirms it.');
  else if (result.state === 'closed') toast(action === 'cancel' ? 'Checkout canceled. No payment was taken.' : 'This checkout had already closed. You can start a new one.');
  else toast('Canceling with Stripe. The checkout can no longer be paid and will disappear shortly.', 'info');
  await load(); emit('changed');
}
const name = (item: StartedCheckout) => item.product_name ?? 'Your purchase';
const price = (item: StartedCheckout) => money(item.unit_amount, item.currency) + (item.interval ? ' per ' + item.interval : '');
defineExpose({ load, items });
onMounted(load);
</script>

<template>
  <section v-if="items.length" class="callout started-checkouts" data-tone="info" aria-label="Checkouts in progress">
    <CreditCard :size="18" aria-hidden="true" />
    <div class="callout-body">
      <strong>{{ orderId ? 'You already started a checkout for this item' : items.length === 1 ? 'You have a checkout in progress' : 'You have checkouts in progress' }}</strong>
      <span v-if="!compact">Complete the payment on Stripe’s page, or cancel it. Nothing is charged until you pay. <a href="/user/docs/en/payments.html#checkout-open">Learn more</a></span>
      <ul class="started-list">
        <li v-for="item in items" :key="item.order_id" class="started-row">
          <div class="cell-main"><span>{{ name(item) }} · <span class="tabular">{{ price(item) }}</span></span>
            <span class="subtle-text">Started {{ dateTime(item.created_at) }}<template v-if="item.state === 'starting'"> · being confirmed with Stripe</template><template v-else-if="item.state === 'closing'"> · canceling</template></span>
            <span v-if="problem[item.order_id]" class="subtle-text" data-tone="danger" role="alert">{{ problem[item.order_id] }}</span></div>
          <div v-if="item.state !== 'closing'" class="row" style="flex-wrap:nowrap">
            <button type="button" class="btn btn-ghost btn-sm" :disabled="!!busy" :aria-label="'Cancel checkout for ' + name(item)" @click="act(item, 'cancel')"><span v-if="busy === item.order_id + 'cancel'" class="spinner" aria-hidden="true" /><X v-else :size="14" aria-hidden="true" />Cancel</button>
            <button type="button" class="btn btn-primary btn-sm" :disabled="!!busy" :aria-label="'Continue to payment for ' + name(item)" @click="act(item, 'continue')"><span v-if="busy === item.order_id + 'continue'" class="spinner" aria-hidden="true" />Continue to payment</button>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>
