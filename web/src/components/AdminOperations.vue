<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { RefreshCw } from '@lucide/vue';
import { adminGet, describeError, formatAmount, formatEpoch, formatIso } from '../lib/admin-api';

const props = defineProps<{ view: 'orders' | 'apps' | 'audit' | 'reconciliation' | 'health' }>();
const data = ref<any>(null);
const error = ref('');
const filter = ref('');
const endpoints = { orders: '/v1/admin/orders', apps: '/v1/admin/apps', audit: '/v1/admin/audit', reconciliation: '/v1/admin/reconciliation', health: '/v1/admin/health' };
const checkLabels: Record<string, string> = {
  checkout_unknown: 'Checkouts with unknown Stripe state', checkout_open_stale: 'Open checkouts older than one day',
  paid_unfulfilled: 'Paid orders awaiting fulfillment', stripe_events_retrying: 'Stripe events being retried',
  stripe_events_failed: 'Stripe events that failed', refund_commands_open: 'Refund requests not yet confirmed',
  gifts_incomplete: 'Gifts with pending components', signup_gifts_reconcile: 'Registration gifts needing reconciliation',
  quota_projection_lagging: 'Usage projections behind by more than an hour', retirement_jobs_due: 'Product retirements due',
  catalog_configuration_required: 'Apps waiting for catalog configuration',
};
const flagLabels: Record<string, string> = {
  stripe_checkout_enabled: 'Stripe Checkout', stripe_admin_refunds_enabled: 'Administrator refunds', stripe_portal_enabled: 'Customer Portal',
  signup_gifts_enabled: 'Registration gifts', private_storage_enabled: 'Private storage pilot', ai_gateway_enabled: 'AI Gateway',
};

async function load(path?: string) {
  error.value = '';
  data.value = null;
  let url = path ?? endpoints[props.view];
  if (!path && props.view === 'orders' && filter.value) url += '?payment_status=' + filter.value;
  const result = await adminGet<any>(url);
  if (result.ok) data.value = result.data; else error.value = describeError(result.code);
}

async function more() {
  if (!data.value?.next_before) return;
  const previous = data.value.items;
  const result = await adminGet<any>('/v1/admin/audit?before=' + data.value.next_before);
  if (result.ok) data.value = { ...result.data, items: [...previous, ...result.data.items] };
}
onMounted(() => load());
</script>

<template>
  <section class="ui-card section-stack" :aria-label="props.view">
    <div class="inline-form spread">
      <label v-if="props.view === 'orders'">Payment status
        <select v-model="filter" class="ui-input" @change="load()"><option value="">All</option><option value="unpaid">Unpaid</option><option value="paid">Paid</option><option value="failed">Failed</option></select>
      </label>
      <span v-else></span>
      <button class="ui-button-ghost" type="button" @click="load()"><RefreshCw :size="16" aria-hidden="true"/> Refresh</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="!data" role="status">Loading…</p>

    <template v-else-if="props.view === 'orders'">
      <div v-if="data.items.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>Created</th><th>User</th><th>App</th><th>Amount</th><th>Checkout</th><th>Payment</th><th>Fulfillment</th></tr></thead>
          <tbody><tr v-for="order in data.items" :key="order.order_id">
            <td>{{ formatEpoch(order.created_at) }}</td><td><a :href="'/dash/users?user=' + encodeURIComponent(order.user_uuid)">{{ order.user_uuid }}</a></td>
            <td>{{ order.app_id }}</td><td>{{ formatAmount(order.unit_amount, order.currency) }}</td><td>{{ order.checkout_state }}</td>
            <td><span class="status-pill" :class="order.payment_status === 'paid' ? 'status-pill--success' : order.payment_status === 'failed' ? 'status-pill--danger' : 'status-pill--warning'">{{ order.payment_status }}</span></td>
            <td>{{ order.fulfillment_status.replace('_', ' ') }}</td>
          </tr></tbody></table>
      </div>
      <p v-else class="muted">No orders match this filter.</p>
    </template>

    <template v-else-if="props.view === 'apps'">
      <div v-if="data.items.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>App</th><th>Access model</th><th>Status</th><th>Registry version</th><th>Active entitlements</th><th>Live products</th><th>Pending tasks</th></tr></thead>
          <tbody><tr v-for="app in data.items" :key="app.app_id">
            <td>{{ app.app_id }}</td><td>{{ app.access_model }}</td><td>{{ app.status }}</td><td>{{ app.registry_version }}</td>
            <td>{{ app.active_entitlements }}</td><td>{{ app.live_products }}</td>
            <td><span v-for="task in app.pending_tasks" :key="task" class="status-pill status-pill--warning">{{ task === 'lifetime' ? 'Lifetime product' : 'Custom products' }}</span><span v-if="!app.pending_tasks.length">—</span></td>
          </tr></tbody></table>
      </div>
      <p v-else class="muted">No Apps have synchronized with Billing yet.</p>
    </template>

    <template v-else-if="props.view === 'audit'">
      <div v-if="data.items.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Subject</th><th>Target</th><th>Reason</th></tr></thead>
          <tbody><tr v-for="item in data.items" :key="item.id">
            <td>{{ formatEpoch(item.recorded_at) }}</td><td>{{ item.actor }}</td><td>{{ item.action }}</td><td>{{ item.subject ?? '—' }}</td><td>{{ item.target ?? '—' }}</td><td>{{ item.reason ?? '—' }}</td>
          </tr></tbody></table>
      </div>
      <p v-else class="muted">No administrative actions recorded yet.</p>
      <button v-if="data.next_before" class="ui-button-secondary" type="button" @click="more">Load older entries</button>
    </template>

    <template v-else-if="props.view === 'reconciliation'">
      <p class="muted">Checked {{ formatIso(data.checked_at) }}. Non-zero counts need attention; automated jobs retry most of them every five minutes.</p>
      <dl class="kv">
        <div v-for="(value, key) in data.checks" :key="key"><dt>{{ checkLabels[key] ?? key }}</dt>
          <dd><span class="status-pill" :class="value === null ? 'status-pill--danger' : value ? 'status-pill--warning' : 'status-pill--success'">{{ value === null ? 'Unavailable' : value }}</span></dd></div>
      </dl>
      <template v-if="data.incomplete_gifts.length">
        <h3>Gifts with pending components</h3>
        <ul class="plain-list"><li v-for="gift in data.incomplete_gifts" :key="gift.gift_id"><a href="/dash/gifts">{{ gift.target_uuid }}</a> · {{ gift.state.replace('_', ' ') }} · {{ formatEpoch(gift.updated_at) }}</li></ul>
      </template>
    </template>

    <template v-else-if="props.view === 'health'">
      <dl class="kv">
        <div><dt>Release mode</dt><dd>{{ data.release_mode }}</dd></div>
        <div><dt>Environment</dt><dd>{{ data.environment }}</dd></div>
        <div><dt>Stripe</dt><dd>{{ data.stripe.configured ? 'Configured (' + data.stripe.mode + ')' : 'Not configured' }}</dd></div>
        <div v-for="(value, key) in data.bindings" :key="key"><dt>{{ String(key).replace('_', ' ') }}</dt>
          <dd><span class="status-pill" :class="value ? 'status-pill--success' : 'status-pill--danger'">{{ value ? 'Available' : 'Missing' }}</span></dd></div>
      </dl>
      <h3>Feature flags</h3>
      <dl class="kv">
        <div v-for="(value, key) in data.flags" :key="key"><dt>{{ flagLabels[key] ?? key }}</dt>
          <dd><span class="status-pill" :class="value ? 'status-pill--success' : 'status-pill--primary'">{{ value ? 'Enabled' : 'Disabled' }}</span></dd></div>
      </dl>
    </template>
  </section>
</template>
