<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { adminGet, formatAmount, formatEpoch } from '../lib/admin-api';

type Subscription = { id: string; app_id: string; plan_id: string; plan_name: string; status: string; current_period_end: number | null;
  cancel_at_period_end: boolean; interval: string | null; unit_amount: number | null; currency: string | null; access_until: number | null; active: boolean };

const props = defineProps<{ portalAvailable: boolean }>();
const emit = defineEmits<{ openPortal: [] }>();
const items = ref<Subscription[] | null>(null);
const error = ref(false);
const statusLabels: Record<string, string> = { active: 'Active', trialing: 'Trial', past_due: 'Payment overdue', incomplete: 'Awaiting payment',
  canceled: 'Cancelled', unpaid: 'Unpaid', incomplete_expired: 'Expired', paused: 'Paused' };

async function load() {
  error.value = false;
  const result = await adminGet<{ items: Subscription[] }>('/v1/me/subscriptions');
  if (result.ok) items.value = result.data.items; else error.value = true;
}
onMounted(load);
</script>

<template>
  <section class="section-stack">
    <article class="ui-card section-stack" aria-labelledby="my-subs">
      <h2 id="my-subs">Subscriptions</h2>
      <p v-if="error" role="alert">Your subscriptions could not be loaded. <button class="ui-button-ghost" type="button" @click="load">Try again</button></p>
      <p v-else-if="!items" role="status">Loading subscriptions…</p>
      <template v-else-if="items.length">
        <div class="table-wrap" tabindex="0">
          <table class="data-table"><thead><tr><th>Plan</th><th>App</th><th>Price</th><th>Status</th><th>Access until</th></tr></thead>
            <tbody><tr v-for="item in items" :key="item.id">
              <td>{{ item.plan_name }}</td><td>{{ item.app_id }}</td>
              <td>{{ item.unit_amount !== null && item.currency ? formatAmount(item.unit_amount, item.currency) + (item.interval === 'year' ? ' / year' : ' / month') : '—' }}</td>
              <td><span class="status-pill" :class="item.active ? 'status-pill--success' : 'status-pill--primary'">{{ statusLabels[item.status] ?? item.status }}</span>
                <small v-if="item.cancel_at_period_end" class="muted"> · ends at period end</small></td>
              <td>{{ item.access_until ? formatEpoch(item.access_until) : '—' }}</td>
            </tr></tbody></table>
        </div>
        <p class="muted">Change your plan, payment method or cancel in the secure Stripe billing portal. Cancelling keeps access until the end of the paid period.</p>
        <div class="inline-form"><button v-if="props.portalAvailable" class="ui-button-primary" type="button" @click="emit('openPortal')">Manage subscriptions</button></div>
      </template>
      <p v-else class="muted">You have no subscriptions. Subscription plans for Apps appear in the <a href="/store">store</a>.</p>
    </article>
  </section>
</template>
