<script setup lang="ts">
import { computed } from 'vue';
import {
  AlertCircle,
  AlertTriangle,
  ExternalLink,
  Lock,
  LogIn,
  Minus,
  Plus,
  RefreshCw,
  ShieldAlert,
} from '@lucide/vue';
import type { CatalogItem, CheckoutSessionResult } from '../lib/api-types';
import { BILLING_ENDPOINTS, formatMoney } from '../lib/billing-api';
import AppDialog from './AppDialog.vue';

const props = defineProps<{
  open: boolean;
  item: CatalogItem | null;
  quantity: number;
  submitting: boolean;
  operationId: string | null;
  result: CheckoutSessionResult | null;
  loginUrl: string;
}>();

const emit = defineEmits<{
  close: [];
  'update:quantity': [value: number];
  submit: [];
}>();

const MIN_QTY = 1;
const MAX_QTY = 99;

const isRedirecting = computed(() => props.result?.kind === 'ready');
const isFailure = computed(() => props.result !== null && props.result.kind !== 'ready');
const isSingleQuantityOffer = computed(
  () =>
    props.item?.accessModel?.toLowerCase() === 'lifetime' ||
    props.item?.kind?.toLowerCase() === 'lifetime_access',
);

const unitPriceText = computed(() => {
  if (!props.item) return null;
  return formatMoney(props.item.unitAmount, props.item.currency);
});

const totalPriceText = computed(() => {
  if (!props.item || props.item.unitAmount === null || !props.item.currency) return null;
  return formatMoney(props.item.unitAmount * props.quantity, props.item.currency);
});

const failureHeading = computed(() => {
  const res = props.result;
  if (!res || res.kind === 'ready') return '';
  switch (res.kind) {
    case 'unauthenticated':
      return 'Sign in required to start checkout';
    case 'forbidden':
      return 'Checkout blocked or disabled (HTTP 403)';
    case 'conflict':
      return 'Checkout request conflict (HTTP 409)';
    case 'not_enabled':
      return 'Checkout endpoint not enabled yet';
    case 'unavailable':
      return `Checkout temporarily unavailable (HTTP ${res.status})`;
    case 'untrusted_redirect':
      return 'Checkout redirect blocked';
    case 'error':
      return res.status ? `Checkout failed (HTTP ${res.status})` : 'Checkout request failed';
  }
});

const failureStatus = computed(() => {
  const res = props.result;
  if (!res || res.kind === 'ready' || !('status' in res) || !res.status) return null;
  return res.status;
});

const failureCode = computed(() => {
  const res = props.result;
  if (!res || res.kind === 'ready' || !('code' in res) || !res.code) return null;
  return res.code;
});

const failureRequestId = computed(() => {
  const res = props.result;
  if (!res || res.kind === 'ready' || !('requestId' in res) || !res.requestId) return null;
  return res.requestId;
});

const failureRetryAfter = computed(() => {
  const res = props.result;
  if (!res || res.kind === 'ready' || !('retryAfter' in res) || !res.retryAfter) return null;
  return res.retryAfter;
});

const displayOperationId = computed(() => {
  if (props.result && 'operationId' in props.result && props.result.operationId) {
    return props.result.operationId;
  }
  return props.operationId;
});

function setQuantity(next: number) {
  if (props.submitting || isRedirecting.value) return;
  const clamped = Math.min(MAX_QTY, Math.max(MIN_QTY, Math.trunc(next)));
  if (Number.isSafeInteger(clamped) && clamped !== props.quantity) {
    emit('update:quantity', clamped);
  }
}

function handleQuantityInput(event: Event) {
  const raw = (event.target as HTMLInputElement).value;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isSafeInteger(parsed)) {
    setQuantity(parsed);
  }
}

function handleClose() {
  if (props.submitting) return;
  emit('close');
}
</script>

<template>
  <AppDialog
    :open="open && item !== null"
    title="Confirm Stripe Checkout"
    title-id="checkout-dialog-title"
    @close="handleClose"
  >
    <template v-if="item">
      <div class="checkout-summary">
        <div class="checkout-summary-row">
          <span class="checkout-summary-label">Offer</span>
          <span class="checkout-summary-value">{{ item.name }}</span>
        </div>
        <div v-if="item.priceCode" class="checkout-summary-row">
          <span class="checkout-summary-label">Price code</span>
          <span class="checkout-summary-value mono">{{ item.priceCode }}</span>
        </div>
        <div v-if="item.accessModel || item.interval" class="checkout-summary-row">
          <span class="checkout-summary-label">Billing terms</span>
          <span class="checkout-summary-value">
            <template v-if="item.accessModel">{{ item.accessModel }}</template>
            <template v-if="item.accessModel && item.interval"> · </template>
            <template v-if="item.interval">Every {{ item.interval }}</template>
          </span>
        </div>
        <div class="checkout-summary-row">
          <span class="checkout-summary-label">Unit price</span>
          <span class="checkout-summary-value tabular">
            {{ unitPriceText ?? 'Determined at checkout' }}
          </span>
        </div>
        <div class="checkout-summary-row checkout-summary-row--control">
          <label v-if="!isSingleQuantityOffer" for="checkout-quantity-input" class="checkout-summary-label">
            Quantity
          </label>
          <span v-else class="checkout-summary-label">Quantity</span>
          <span v-if="isSingleQuantityOffer" class="checkout-summary-value tabular">
            1 (single account grant)
          </span>
          <div v-else class="qty-stepper">
            <button
              type="button"
              class="ui-icon-button"
              :disabled="submitting || isRedirecting || quantity <= MIN_QTY"
              aria-label="Decrease quantity"
              @click="setQuantity(quantity - 1)"
            >
              <Minus :size="16" :stroke-width="1.75" aria-hidden="true" />
            </button>
            <input
              id="checkout-quantity-input"
              type="number"
              inputmode="numeric"
              class="ui-input qty-input tabular"
              :min="MIN_QTY"
              :max="MAX_QTY"
              step="1"
              :value="quantity"
              :disabled="submitting || isRedirecting"
              @change="handleQuantityInput"
            />
            <button
              type="button"
              class="ui-icon-button"
              :disabled="submitting || isRedirecting || quantity >= MAX_QTY"
              aria-label="Increase quantity"
              @click="setQuantity(quantity + 1)"
            >
              <Plus :size="16" :stroke-width="1.75" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div class="checkout-summary-row checkout-summary-row--total">
          <span class="checkout-summary-label">Estimated total</span>
          <span class="checkout-summary-total tabular">
            {{ totalPriceText ?? 'Shown on Stripe Checkout' }}
          </span>
        </div>
      </div>

      <p class="checkout-footnote">
        Payment happens exclusively on <span class="mono">checkout.stripe.com</span>. Orders and entitlements update only after the Billing service confirms Stripe payment completion.
      </p>

      <div
        v-if="result && result.kind === 'ready'"
        class="inline-notice inline-notice--info"
        role="status"
        aria-live="polite"
      >
        <div class="inline-notice-head">
          <RefreshCw :size="16" :stroke-width="1.75" class="spin-icon" aria-hidden="true" />
          <strong>Redirecting to Stripe Checkout…</strong>
        </div>
        <p class="inline-notice-body">
          Checkout session created for order <span class="mono">{{ result.data.order_id }}</span>. If your browser does not redirect automatically, open Stripe Checkout directly below.
        </p>
        <div class="state-actions">
          <a
            class="ui-button-primary"
            :href="result.data.url"
          >
            <span>Open checkout.stripe.com</span>
            <ExternalLink :size="15" :stroke-width="1.75" aria-hidden="true" />
          </a>
        </div>
      </div>

      <div
        v-else-if="isFailure && result"
        class="inline-notice"
        :class="
          result.kind === 'unavailable' || result.kind === 'conflict' || result.kind === 'not_enabled'
            ? 'inline-notice--warning'
            : 'inline-notice--danger'
        "
        role="alert"
      >
        <div class="inline-notice-head">
          <Lock v-if="result.kind === 'unauthenticated' || result.kind === 'forbidden'" :size="16" :stroke-width="1.75" aria-hidden="true" />
          <ShieldAlert v-else-if="result.kind === 'untrusted_redirect'" :size="16" :stroke-width="1.75" aria-hidden="true" />
          <AlertTriangle v-else-if="result.kind === 'unavailable' || result.kind === 'conflict' || result.kind === 'not_enabled'" :size="16" :stroke-width="1.75" aria-hidden="true" />
          <AlertCircle v-else :size="16" :stroke-width="1.75" aria-hidden="true" />
          <strong>{{ failureHeading }}</strong>
        </div>
        <p class="inline-notice-body">{{ result.message }}</p>

        <div class="state-meta-row">
          <span class="status-pill mono">POST {{ BILLING_ENDPOINTS.checkoutSession }}</span>
          <span v-if="failureStatus" class="status-pill mono">HTTP {{ failureStatus }}</span>
          <span v-if="failureCode" class="status-pill mono">{{ failureCode }}</span>
          <span v-if="failureRetryAfter" class="status-pill mono">Retry-After: {{ failureRetryAfter }}</span>
          <span v-if="failureRequestId" class="status-pill mono">Request: {{ failureRequestId }}</span>
        </div>

        <p v-if="displayOperationId" class="inline-notice-meta">
          Idempotent retry keeps operation ID <span class="mono">{{ displayOperationId }}</span>.
        </p>
      </div>
    </template>

    <template #actions>
      <button
        type="button"
        class="ui-button-secondary"
        :disabled="submitting"
        @click="handleClose"
      >
        {{ isRedirecting ? 'Close' : 'Cancel' }}
      </button>

      <a
        v-if="result?.kind === 'unauthenticated'"
        class="ui-button-primary"
        :href="loginUrl"
      >
        <LogIn :size="16" :stroke-width="1.75" aria-hidden="true" />
        <span>Sign in with Aryuki Account</span>
      </a>

      <button
        v-else-if="!isRedirecting"
        type="button"
        class="ui-button-primary"
        :disabled="submitting || !item?.priceCode"
        :aria-busy="submitting"
        @click="emit('submit')"
      >
        <RefreshCw
          v-if="submitting"
          :size="16"
          :stroke-width="1.75"
          class="spin-icon"
          aria-hidden="true"
        />
        <ExternalLink
          v-else
          :size="16"
          :stroke-width="1.75"
          aria-hidden="true"
        />
        <span>
          {{
            submitting
              ? 'Creating Stripe session…'
              : isFailure
                ? 'Retry checkout'
                : 'Continue to Stripe'
          }}
        </span>
      </button>
    </template>
  </AppDialog>
</template>
