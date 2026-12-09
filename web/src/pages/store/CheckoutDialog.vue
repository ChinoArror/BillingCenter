<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Lock, ShieldCheck } from '@lucide/vue';
import type { CatalogItem, CheckoutSessionResult } from '../../lib/api-types';
import { CheckoutOperationTracker, createCheckoutSession, validateStripeCheckoutUrl } from '../../lib/billing-api';
import { loginPath } from '../../lib/session';
import { money } from '../../lib/format';
import UiModal from '../../components/ui/UiModal.vue';
import StartedCheckouts from '../../components/StartedCheckouts.vue';

// Confirms the offer, then starts Stripe Checkout. A retry after a refused or unconfirmed start uses a new operation ID:
// the server never opens a second checkout for the same App, and answers with the one already started instead, which
// the customer can continue or cancel here. Payment completion is confirmed by Stripe later; this dialog never claims success.
const props = defineProps<{ item: CatalogItem | null; productName: string }>();
const emit = defineEmits<{ close: [] }>();
const tracker = new CheckoutOperationTracker();
const busy = ref(false);
const result = ref<CheckoutSessionResult | null>(null);
watch(() => props.item, () => { result.value = null; });
const recurring = computed(() => props.item?.interval === 'month' || props.item?.interval === 'year');
async function start() {
  const item = props.item;
  if (!item?.priceCode || busy.value) return;
  busy.value = true; result.value = null;
  const operation = tracker.getOrCreate(item.priceCode, 1);
  const response = await createCheckoutSession({ price_code: item.priceCode, quantity: 1, operation_id: operation });
  result.value = response;
  // The start failed or wasn't confirmed: the next attempt is a fresh one (the server guards against duplicates).
  if (response.kind === 'unavailable' || response.kind === 'error') tracker.reset(item.priceCode, 1);
  if (response.kind === 'ready') {
    const url = validateStripeCheckoutUrl(response.data.url);
    if (url) { tracker.reset(item.priceCode, 1); window.location.assign(url); return; }
    result.value = { kind: 'untrusted_redirect', status: 200, orderId: response.data.order_id, operationId: operation, message: 'For your safety, checkout was stopped because the payment page address could not be verified.' };
  }
  busy.value = false;
}
const failure = computed(() => result.value && result.value.kind !== 'ready' && !inProgress.value ? result.value : null);
// A checkout for this App was already started: show it with Continue to payment and Cancel.
const inProgress = computed(() => result.value?.kind === 'conflict' && result.value.code === 'checkout_in_progress' ? result.value.orderId ?? null : null);
const failureCopy = computed(() => {
  const r = failure.value;
  if (!r) return '';
  if ('code' in r && r.code === 'offer_unavailable') return 'You already have access to this App, or a checkout for it is still open. Check your transactions before trying again.';
  return r.message;
});
</script>

<template>
  <UiModal :open="!!item" :title="'Buy ' + productName" description="Review your purchase. You’ll pay on Stripe’s secure page." @close="!busy && emit('close')">
    <template v-if="item">
      <div class="subtle-box">
        <div class="kv-row"><span>Item</span><strong>{{ productName }}</strong></div>
        <div class="kv-row"><span>Type</span><span>{{ recurring ? (item.interval === 'year' ? 'Annual subscription' : 'Monthly subscription') : 'One-time purchase, lifetime access' }}</span></div>
        <div class="kv-row"><span>{{ recurring ? 'Price per ' + item.interval : 'Price' }}</span><strong class="tabular">{{ money(item.unitAmount, item.currency) }}</strong></div>
      </div>
      <ul class="feature-list subtle-text">
        <li><ShieldCheck :size="15" aria-hidden="true" />Payment is processed by Stripe. Aryuki never sees your card details.</li>
        <li><ShieldCheck :size="15" aria-hidden="true" />{{ recurring ? 'Renews automatically. Cancel any time in Subscriptions; access continues until the end of the paid period.' : 'Access starts as soon as Stripe confirms your payment.' }}</li>
      </ul>
      <StartedCheckouts v-if="inProgress" :order-id="inProgress" compact @changed="result = null" />
      <div v-if="failure" class="callout" :data-tone="failure.kind === 'unauthenticated' ? 'neutral' : 'danger'" role="alert">
        <div class="callout-body"><strong>Checkout couldn’t start</strong><span>{{ failureCopy }}</span>
          <div class="callout-actions"><a v-if="failure.kind === 'unauthenticated'" class="btn btn-primary btn-sm" :href="loginPath()">Sign in</a>
            <span v-else-if="failure.kind === 'unavailable' || failure.kind === 'error'" class="subtle-text">Trying again is safe and will not charge you twice.</span></div></div>
      </div>
    </template>
    <template #footer>
      <span class="foot-note"><Lock :size="12" aria-hidden="true" style="display:inline" /> Secure checkout by Stripe</span>
      <button type="button" class="btn btn-secondary" :disabled="busy" @click="emit('close')">Cancel</button>
      <button v-if="!inProgress" type="button" class="btn btn-primary" :disabled="busy" @click="start"><span v-if="busy" class="spinner" aria-hidden="true" />{{ busy ? 'Opening Stripe…' : failure ? 'Try again' : 'Continue to payment' }}</button>
    </template>
  </UiModal>
</template>
