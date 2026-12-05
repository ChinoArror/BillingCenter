<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { formatMoney } from '../lib/billing-api';

type Dispute = {dispute_id:string;order_id:string;currency:string;amount:number;status:string;reason:string|null;evidence_due_at:number|null};
const items=ref<Dispute[]>();
const error=ref(false);
async function load() {
  error.value=false;
  try {
    const response=await fetch('/v1/admin/disputes',{signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error();
    items.value=(await response.json()).items;
  } catch { error.value=true; }
}
const date=(seconds:number)=>new Date(seconds*1000).toLocaleString('en');
onMounted(load);
</script>

<template>
  <section class="ui-card section-stack" aria-labelledby="disputes-heading">
    <h2 id="disputes-heading">Disputes</h2>
    <p>Review verified Stripe disputes associated with Billing orders. Submit evidence in Stripe.</p>
    <div v-if="error" role="alert">Could not load disputes. <button class="ui-button-secondary" type="button" @click="load">Retry</button></div>
    <p v-else-if="!items" role="status">Loading disputes…</p>
    <p v-else-if="!items.length">No disputes recorded.</p>
    <div v-else class="table-wrap" tabindex="0" role="region" aria-label="Recent disputes">
      <table class="data-table">
        <thead><tr><th scope="col">Dispute</th><th scope="col">Order</th><th scope="col">Amount</th><th scope="col">Status</th><th scope="col">Evidence due</th></tr></thead>
        <tbody><tr v-for="item in items" :key="item.dispute_id">
          <th scope="row">{{ item.dispute_id }}</th><td>{{ item.order_id }}</td><td>{{ formatMoney(item.amount,item.currency) }}</td>
          <td>{{ item.status.replaceAll('_',' ') }}<small v-if="item.reason"> · {{ item.reason.replaceAll('_',' ') }}</small></td>
          <td>{{ item.evidence_due_at ? date(item.evidence_due_at) : '—' }}</td>
        </tr></tbody>
      </table>
    </div>
  </section>
</template>
