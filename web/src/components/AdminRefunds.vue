<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { RefreshCw } from '@lucide/vue';
import { fetchResource, formatDateTime, formatMoney } from '../lib/billing-api';
import type { ResourceState } from '../lib/api-types';
import StateCard from './StateCard.vue';

type Refund = {
  refund_id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: keyof typeof statusLabels;
  observed_at: number;
};

const statusLabels = {
  pending: 'Pending',
  requires_action: 'Action required',
  succeeded: 'Succeeded',
  failed: 'Failed',
  canceled: 'Canceled',
};

const endpoint = '/v1/admin/refunds';
const state = ref<ResourceState<Refund[]>>({ kind:'loading' });
const props = defineProps<{ loginUrl: string }>();

function parseRefunds(input: unknown): Refund[] | null {
  if (typeof input !== 'object' || input === null || !('items' in input) || !Array.isArray(input.items)) return null;
  const items: unknown[] = input.items;
  const valid = items.every(item => {
    if (typeof item !== 'object' || item === null) return false;
    const row = item as Partial<Refund>;
    return typeof row.refund_id === 'string' && /^re_[A-Za-z0-9_]+$/.test(row.refund_id)
      && typeof row.order_id === 'string' && /^[A-Za-z0-9_-]+$/.test(row.order_id)
      && typeof row.amount === 'number' && Number.isSafeInteger(row.amount) && row.amount > 0
      && typeof row.currency === 'string' && /^[a-z]{3}$/.test(row.currency)
      && typeof row.observed_at === 'number' && Number.isSafeInteger(row.observed_at)
      && row.observed_at > 0 && row.observed_at < 8_640_000_000_000
      && typeof row.status === 'string' && Object.hasOwn(statusLabels,row.status);
  });
  return valid ? items as Refund[] : null;
}

async function load() {
  state.value = { kind:'loading' };
  state.value = await fetchResource(endpoint,parseRefunds);
}

onMounted(load);
</script>

<template>
  <section class="section-stack">
    <div class="refund-heading">
      <p>Reconciled Stripe refunds for Billing orders.</p>
      <button class="ui-button-secondary" type="button" :disabled="state.kind==='loading'" @click="load">
        <RefreshCw :size="16" aria-hidden="true" />
        Refresh refunds
      </button>
    </div>
    <StateCard v-if="state.kind!=='ready'" :state="state" :endpoint="endpoint" :login-url="props.loginUrl"
      title="Refund records" @retry="load" />
    <p v-else-if="!state.data.length" class="ui-card">No refunds recorded.</p>
    <div v-else class="table-wrap refund-table" tabindex="0" role="region" aria-label="Recent refund records">
      <table class="data-table">
        <caption class="sr-only">Recent refund records</caption>
        <thead>
          <tr>
            <th scope="col">Refund</th>
            <th scope="col" class="refund-amount">Amount</th>
            <th scope="col">Status</th>
            <th scope="col">Order</th>
            <th scope="col">Stripe event time</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="refund in state.data" :key="refund.refund_id">
            <th scope="row" class="refund-id mono">{{ refund.refund_id }}</th>
            <td class="tabular refund-amount">{{ formatMoney(refund.amount, refund.currency) }}</td>
            <td>{{ statusLabels[refund.status] }}</td>
            <td class="mono">{{ refund.order_id }}</td>
            <td><time :datetime="new Date(refund.observed_at * 1000).toISOString()">
              {{ formatDateTime(new Date(refund.observed_at * 1000).toISOString()) }}
            </time></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.refund-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: .75rem; }
.refund-heading p { color: var(--text-secondary); margin: 0; }
.refund-table { max-block-size: 65vh; }
.refund-table thead { position: sticky; inset-block-start: 0; }
.refund-table tbody .refund-id { background: var(--surface); color: var(--text-primary); }
.refund-table .refund-amount { text-align: end; white-space: nowrap; }
</style>
