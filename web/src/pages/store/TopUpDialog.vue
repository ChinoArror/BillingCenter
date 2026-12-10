<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Lock, ShieldCheck, Sparkles } from '@lucide/vue';
import type { CheckoutSessionResult, TopupOffer } from '../../lib/api-types';
import { CheckoutOperationTracker, createCheckoutSession, validateStripeCheckoutUrl } from '../../lib/billing-api';
import { loginPath } from '../../lib/session';
import { dateOnly, money } from '../../lib/format';
import { credits as creditText } from '../../lib/credits';
import UiModal from '../../components/ui/UiModal.vue';
import StartedCheckouts from '../../components/StartedCheckouts.vue';

// AI credit top-up: the customer chooses a whole-dollar amount within the owner's range and sees the credits and their
// expiry before paying on Stripe. Same safety as other purchases: one operation per attempt, a started checkout can be
// continued or cancelled, and success is confirmed by Stripe later.
const props = defineProps<{ offer: TopupOffer | null; open: boolean }>();
const emit = defineEmits<{ close: [] }>();
const tracker = new CheckoutOperationTracker();
const amount = ref<number | null>(100);
const busy = ref(false);
const result = ref<CheckoutSessionResult | null>(null);
watch(() => props.open, open => { if (open) { result.value = null; amount.value = clamp(100); } });

const clamp = (value: number) => props.offer ? Math.min(props.offer.max, Math.max(props.offer.min, Math.round(value))) : value;
const suggestions = computed(() => props.offer ? [50, 100, 200, 500].filter(value => value >= props.offer!.min && value <= props.offer!.max) : []);
const valid = computed(() => !!props.offer && Number.isSafeInteger(amount.value) && amount.value! >= props.offer.min && amount.value! <= props.offer.max);
const credits = computed(() => valid.value ? amount.value! * props.offer!.unitsPerHkd : null);
const expires = computed(() => props.offer ? dateOnly(Date.now() + props.offer.validityDays * 86400000) : '');
const fill = computed(() => props.offer && valid.value ? ((amount.value! - props.offer.min) / (props.offer.max - props.offer.min)) * 100 : 0);
const error = computed(() => props.offer && amount.value !== null && !valid.value ? `Choose a whole amount from ${money(props.offer.min * 100, props.offer.currency)} to ${money(props.offer.max * 100, props.offer.currency)}.` : '');

async function start() {
  if (!valid.value || busy.value) return;
  busy.value = true; result.value = null;
  const key = 'topup-' + amount.value;
  const operation = tracker.getOrCreate(key, 1);
  const response = await createCheckoutSession({ topup_amount: amount.value!, quantity: 1, operation_id: operation });
  result.value = response;
  if (response.kind === 'unavailable' || response.kind === 'error') tracker.reset(key, 1);
  if (response.kind === 'ready') {
    const url = validateStripeCheckoutUrl(response.data.url);
    if (url) { tracker.reset(key, 1); window.location.assign(url); return; }
    result.value = { kind: 'untrusted_redirect', status: 200, orderId: response.data.order_id, operationId: operation, message: 'For your safety, checkout was stopped because the payment page address could not be verified.' };
  }
  busy.value = false;
}
const inProgress = computed(() => result.value?.kind === 'conflict' && result.value.code === 'checkout_in_progress' ? result.value.orderId ?? null : null);
const failure = computed(() => result.value && result.value.kind !== 'ready' && !inProgress.value ? result.value : null);
const failureCopy = computed(() => {
  const r = failure.value;
  if (!r) return '';
  if ('code' in r && r.code === 'offer_unavailable') return 'Top-ups aren’t available right now. Please try again later.';
  if ('code' in r && r.code === 'invalid_topup_amount') return error.value || 'That amount can’t be used.';
  return r.message;
});
</script>

<template>
  <UiModal :open="open && !!offer" title="Top up AI credits" description="Choose an amount. You’ll pay on Stripe’s secure page." @close="!busy && emit('close')">
    <template v-if="offer">
      <div class="topup">
        <label class="topup-amount" for="topup-amount">
          <span class="topup-label">Amount</span>
          <span class="topup-field" :data-invalid="!!error || undefined">
            <span class="topup-currency" aria-hidden="true">HK$</span>
            <input id="topup-amount" v-model.number="amount" type="number" inputmode="numeric" :min="offer.min" :max="offer.max" step="1"
              :aria-invalid="!!error" aria-describedby="topup-range topup-error" @blur="amount = amount === null ? clamp(offer.min) : amount">
          </span>
        </label>
        <input class="topup-slider" type="range" :min="offer.min" :max="offer.max" step="1" :value="valid ? amount! : offer.min" :style="{ '--fill': fill + '%' }"
          aria-label="Adjust amount" @input="amount = Number(($event.target as HTMLInputElement).value)">
        <div id="topup-range" class="topup-range"><span>{{ money(offer.min * 100, offer.currency) }}</span><span>{{ money(offer.max * 100, offer.currency) }}</span></div>
        <div class="topup-chips" role="group" aria-label="Suggested amounts">
          <button v-for="value in suggestions" :key="value" type="button" class="topup-chip" :aria-pressed="amount === value" @click="amount = value">{{ money(value * 100, offer.currency) }}</button>
        </div>
        <p id="topup-error" class="field-error" role="alert">{{ error }}</p>

        <div class="topup-result" aria-live="polite">
          <span class="topup-result-icon" aria-hidden="true"><Sparkles :size="18" /></span>
          <div>
            <span class="topup-result-label">You get</span>
            <strong class="topup-result-value tabular">{{ credits === null ? '—' : creditText(credits) }} <small>AI credits</small></strong>
            <span class="topup-result-meta">1 credit = US$1 of AI usage · {{ creditText(offer.unitsPerHkd, 6) }} credits per HK$1 · valid until {{ expires }}</span>
          </div>
        </div>
      </div>
      <ul class="feature-list subtle-text">
        <li><ShieldCheck :size="15" aria-hidden="true" />Credits are added as soon as Stripe confirms your payment, and work in every App on your account.</li>
        <li><ShieldCheck :size="15" aria-hidden="true" />Credits are valid for one year. Top-ups are generally not refundable. <a href="/user/docs/en/payments.html#top-up">Learn more</a></li>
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
      <button v-if="!inProgress" type="button" class="btn btn-primary" :disabled="busy || !valid" @click="start">
        <span v-if="busy" class="spinner" aria-hidden="true" />{{ busy ? 'Opening Stripe…' : valid ? 'Continue to payment · ' + money(amount! * 100, offer?.currency ?? 'hkd') : 'Continue to payment' }}
      </button>
    </template>
  </UiModal>
</template>

<style scoped>
.topup { display: grid; gap: var(--space-3); }
.topup-amount { display: grid; gap: var(--space-2); }
.topup-label { font-size: var(--text-sm); font-weight: var(--weight-semibold); color: var(--text-2); }
.topup-field { display: flex; align-items: baseline; gap: 8px; padding: 10px 14px; border: 1px solid var(--border-strong); border-radius: var(--radius-md); background: var(--surface); }
.topup-field:focus-within { border-color: var(--accent-solid); box-shadow: 0 0 0 3px var(--accent-soft); }
.topup-field[data-invalid] { border-color: var(--danger, #dc2626); }
.topup-currency { font-size: 20px; font-weight: 600; color: var(--text-2); }
.topup-field input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font-size: 30px; font-weight: 700; letter-spacing: -.02em; color: var(--text); font-variant-numeric: tabular-nums; }
.topup-field input::-webkit-inner-spin-button { opacity: .4; }
.topup-slider { width: 100%; height: 6px; appearance: none; border-radius: 999px; cursor: pointer;
  background: linear-gradient(to right, var(--accent-solid) var(--fill), var(--surface-sunken) var(--fill)); }
.topup-slider::-webkit-slider-thumb { appearance: none; width: 20px; height: 20px; border-radius: 50%; background: var(--surface); border: 2px solid var(--accent-solid); box-shadow: var(--shadow-sm); }
.topup-slider::-moz-range-thumb { width: 18px; height: 18px; border-radius: 50%; background: var(--surface); border: 2px solid var(--accent-solid); }
.topup-slider:focus-visible { outline: 2px solid var(--accent-solid); outline-offset: 4px; }
.topup-range { display: flex; justify-content: space-between; font-size: var(--text-xs, 12px); color: var(--text-3, var(--text-2)); margin-top: -4px; }
.topup-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.topup-chip { border: 1px solid var(--border); background: var(--surface); color: var(--text); border-radius: 999px; padding: 6px 14px; font-size: var(--text-sm); font-weight: var(--weight-medium); cursor: pointer; font-variant-numeric: tabular-nums; }
.topup-chip:hover { border-color: var(--border-strong); }
.topup-chip[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-text); }
.topup .field-error:empty { display: none; }
.topup-result { display: flex; gap: 12px; align-items: flex-start; padding: 14px 16px; border-radius: var(--radius-md); background: var(--surface-sunken); }
.topup-result-icon { width: 36px; height: 36px; flex: none; border-radius: 10px; display: grid; place-items: center; color: var(--accent-text); background: var(--accent-soft); }
.topup-result > div { display: grid; gap: 2px; }
.topup-result-label { font-size: var(--text-xs, 12px); color: var(--text-2); }
.topup-result-value { font-size: 22px; letter-spacing: -.01em; color: var(--text); }
.topup-result-value small { font-size: var(--text-sm); font-weight: var(--weight-medium); color: var(--text-2); }
.topup-result-meta { font-size: var(--text-xs, 12px); color: var(--text-2); }
</style>
