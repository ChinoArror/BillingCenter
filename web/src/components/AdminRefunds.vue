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
type RefundCommand={operation_id:string;order_id:string;status:'dispatching'|'checking'|'confirmed'|'review';amount:number};
const commands=ref<RefundCommand[]>([]);
const canRequest=ref(false);
const orderId=ref('');
const refundAmount=ref('');
const reason=ref('');
const confirmed=ref(false);
const busy=ref(false);
const message=ref('');
let pending:{key:string;id:string}|undefined;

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
  const [refunds,requests]=await Promise.all([fetchResource(endpoint,parseRefunds),
    fetch('/v1/admin/refund-requests',{signal:AbortSignal.timeout(8000)}).then(response=>response.ok?response.json():null).catch(()=>null)]);
  state.value=refunds;
  if (Array.isArray(requests?.items)) commands.value=requests.items;
  canRequest.value=requests?.can_request===true;
}

async function submitRefund() {
  if (busy.value || !confirmed.value) return;
  const [whole,cents='']=refundAmount.value.split('.');
  const amount=Number(whole)*100+Number(cents.padEnd(2,'0'));
  const input={order_id:orderId.value.trim(),amount,reason:reason.value.trim(),confirm:true};
  const key=JSON.stringify(input);
  if (pending?.key!==key) pending={key,id:crypto.randomUUID()};
  const id=pending.id;
  busy.value=true;
  message.value='';
  try {
    const response=await fetch('/v1/admin/refund-requests',{method:'POST',headers:{'content-type':'application/json','idempotency-key':id},
      body:JSON.stringify({...input,operation_id:id}),signal:AbortSignal.timeout(25000)});
    const result=await response.json();
    if (response.ok) {
      message.value=response.status===202?'Refund submitted for reconciliation. Do not issue a second refund.':'Stripe recorded the refund. Use the refund ledger for its payment status.';
      confirmed.value=false;
      await load();
    } else if (result.code==='recent_login_required') {
      message.value='Sign in again to AuthCenter before issuing a refund.';
    } else if (response.status===409) {
      message.value='This order has an unresolved refund or dispute, or the requested amount exceeds the available balance.';
    } else { message.value='The request was rejected. Check the order, amount and your permissions.'; }
  } catch { message.value='Connection interrupted. Keep the same order, amount and reason when checking or retrying.'; }
  finally { busy.value=false; }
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
    <details v-if="canRequest" class="ui-card section-stack">
      <summary>Issue an HKD refund</summary>
      <form class="section-stack" @submit.prevent="submitRefund">
        <label>Order ID <input v-model="orderId" required maxlength="128" autocomplete="off"></label>
        <label>Refund amount (HKD) <input v-model="refundAmount" required inputmode="decimal" pattern="[0-9]+(\.[0-9]{1,2})?" maxlength="12"></label>
        <label>Audit reason <input v-model="reason" required minlength="4" maxlength="300"></label>
        <label class="check-row"><input v-model="confirmed" type="checkbox" required> Refund the approved amount to the original payment method.</label>
        <button type="submit" class="ui-button-primary" :disabled="busy">Issue refund</button>
      </form>
      <p v-if="message" role="status">{{ message }}</p>
    </details>
    <section v-if="commands.length" class="ui-card section-stack" aria-label="Recent refund requests">
      <h2>Refund request reconciliation</h2>
      <ul>
        <li v-for="command in commands" :key="command.operation_id">
          {{ command.order_id }} · {{ formatMoney(command.amount,'hkd') }} · {{ command.status==='confirmed' ? 'Recorded in Stripe' : command.status }}
        </li>
      </ul>
    </section>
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
