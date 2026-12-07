<script setup lang="ts">
import { onMounted } from 'vue';
import { ShieldAlert } from '@lucide/vue';
import { useResource } from '../../lib/resource';
import { dateTime, money } from '../../lib/format';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';

type Dispute = { dispute_id: string; order_id: string; currency: string; amount: number; status: string; reason: string | null; evidence_due_at: number | null };
const list = useResource<{ items: Dispute[] }>(() => '/v1/admin/disputes');
onMounted(list.load);
</script>

<template>
  <PageHeader title="Disputes" description="Payment disputes (chargebacks) verified with Stripe for Billing orders. Submit evidence in the Stripe dashboard. Refunds are blocked while a dispute is open." />
  <StateView :state="list.state.value" :error="list.error.value" :has-data="!!list.data.value" label="disputes" @retry="list.load">
    <EmptyState v-if="!list.data.value?.items.length" :icon="ShieldAlert" title="No disputes" description="If a customer disputes a payment with their bank, it appears here after Stripe notifies Billing." />
    <div v-else class="table-wrap"><table class="table"><thead><tr><th>Order</th><th class="num">Amount</th><th>Status</th><th>Reason</th><th>Evidence due</th></tr></thead>
      <tbody><tr v-for="item in list.data.value.items" :key="item.dispute_id">
        <td><a :href="'/dash/orders?order=' + encodeURIComponent(item.order_id)" class="mono">{{ item.order_id.slice(0, 8) }}…</a><div class="subtle-text mono" style="font-size:11px">{{ item.dispute_id }}</div></td>
        <td class="num">{{ money(item.amount, item.currency) }}</td><td><StatusBadge :status="item.status" /></td><td>{{ item.reason ? item.reason.replace(/_/g, ' ') : '—' }}</td>
        <td class="nowrap">{{ item.evidence_due_at ? dateTime(item.evidence_due_at) : '—' }}</td></tr></tbody></table></div>
  </StateView>
</template>
