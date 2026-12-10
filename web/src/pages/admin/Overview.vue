<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { AlertTriangle, ArrowRight, CheckCircle2, RefreshCw } from '@lucide/vue';
import { adminGet } from '../../lib/admin-api';
import { hasScope } from '../../lib/session';
import { bytes, count, dateTime, money, relative } from '../../lib/format';
import { personName, resolvePeople } from '../../lib/people';
import PageHeader from '../../components/ui/PageHeader.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';

// Operational overview built only from real local data the signed-in administrator may read.
type Order = { order_id: string; user_uuid: string; app_id: string; product_name: string | null; unit_amount: number; currency: string; payment_status: string; fulfillment_status: string; checkout_state: string; created_at: number; refunded_amount: number };
const loading = ref(true);
const fetchedAt = ref<number | null>(null);
const overview = ref<{ catalog?: Array<{ state: string; count: number }>; payments?: Array<{ payment_status: string; count: number }>; storage?: { logical_bytes: number } } | null>(null);
const recon = ref<{ checks: Record<string, number | null>; checked_at: string } | null>(null);
const orders = ref<Order[] | null>(null);
const apps = ref<number | null>(null);
const audit = ref<Array<{ id: string; actor: string; action: string; subject: string | null; target: string | null; recorded_at: number }> | null>(null);
const health = ref<{ flags: Record<string, boolean>; stripe: { configured: boolean; mode: string | null } } | null>(null);
const failed = ref<string[]>([]);
const checkInfo: Record<string, [string, string]> = {
  checkout_unknown: ['Checkouts with unknown Stripe state', '/dash/reconciliation'], checkout_open_stale: ['Checkouts open for more than a day', '/dash/orders'],
  paid_unfulfilled: ['Paid orders not yet delivered', '/dash/orders'], stripe_events_retrying: ['Stripe events being retried', '/dash/reconciliation'],
  stripe_events_failed: ['Stripe events that failed', '/dash/reconciliation'], refund_commands_open: ['Refunds awaiting Stripe confirmation', '/dash/refunds'],
  gifts_incomplete: ['Gifts with undelivered parts', '/dash/gifts'], gift_codes_undelivered: ['Redeemed gift codes still being delivered', '/dash/gifts?tab=codes'], storage_over_limit: ['People over their storage limit (red notice shown to them)', '/dash/storage'], storage_removals_pending: ['Files waiting for Apps to remove (storage over the limit)', '/dash/storage'],
  quota_projection_lagging: ['Usage summaries more than an hour behind', '/dash/reconciliation'], retirement_jobs_due: ['Product retirements due', '/dash/prices'],
  catalog_configuration_required: ['Apps waiting for catalog setup', '/dash/apps'],
};
const attention = computed(() => Object.entries(recon.value?.checks ?? {}).filter(([, value]) => value === null || value > 0));
const paid = computed(() => overview.value?.payments?.find(row => row.payment_status === 'paid')?.count ?? (orders.value ? orders.value.filter(o => o.payment_status === 'paid').length : null));
const onSale = computed(() => overview.value?.catalog?.find(row => row.state === 'live')?.count ?? null);
const openCheckouts = computed(() => orders.value?.filter(order => order.checkout_state === 'open').length ?? null);

async function load() {
  loading.value = true; failed.value = [];
  const tasks: Array<Promise<void>> = [
    adminGet<typeof overview.value>('/v1/admin/overview').then(r => { if (r.ok) overview.value = r.data; else failed.value.push('overview'); }),
  ];
  if (hasScope('operations:read')) tasks.push(
    adminGet<NonNullable<typeof recon.value>>('/v1/admin/reconciliation').then(r => { if (r.ok) recon.value = r.data; else failed.value.push('reconciliation'); }),
    adminGet<{ items: Order[] }>('/v1/admin/orders').then(r => { if (r.ok) { orders.value = r.data.items; resolvePeople(r.data.items.map(o => o.user_uuid)); } else failed.value.push('orders'); }),
    adminGet<{ items: unknown[] }>('/v1/admin/apps').then(r => { if (r.ok) apps.value = r.data.items.length; }),
    adminGet<{ items: NonNullable<typeof audit.value> }>('/v1/admin/audit').then(r => { if (r.ok) { audit.value = r.data.items.slice(0, 8); resolvePeople(audit.value.flatMap(item => [item.actor, item.subject])); } }),
    adminGet<NonNullable<typeof health.value>>('/v1/admin/health').then(r => { if (r.ok) health.value = r.data; }),
  );
  await Promise.all(tasks);
  fetchedAt.value = Date.now();
  loading.value = false;
}
const auditLabels: Record<string, string> = { 'gift.create': 'Sent a gift', 'gift.retry': 'Retried a gift', 'access.grant': 'Granted a permission', 'access.revoke': 'Revoked a permission' };
onMounted(load);
</script>

<template>
  <PageHeader title="Overview" description="What needs attention, recent sales and the state of the commerce system.">
    <span v-if="fetchedAt" class="freshness">Updated {{ relative(fetchedAt) }}</span>
    <button type="button" class="btn btn-secondary btn-sm" :disabled="loading" @click="load"><RefreshCw :size="14" aria-hidden="true" />Refresh</button>
  </PageHeader>
  <section class="metrics-row" aria-label="Key figures">
    <a class="metric" href="/dash/orders"><span class="metric-label">Paid orders</span><span v-if="loading && paid === null" class="skeleton" style="height:28px;width:60px" /><span v-else class="metric-value">{{ count(paid) }}</span><span class="metric-note">All time</span></a>
    <a class="metric" href="/dash/orders"><span class="metric-label">Open checkouts</span><span v-if="loading && openCheckouts === null" class="skeleton" style="height:28px;width:60px" /><span v-else class="metric-value">{{ count(openCheckouts) }}</span><span class="metric-note">Not yet paid, latest 100 orders</span></a>
    <a v-if="hasScope('catalog:write')" class="metric" href="/dash/prices"><span class="metric-label">Products on sale</span><span v-if="loading && onSale === null" class="skeleton" style="height:28px;width:60px" /><span v-else class="metric-value">{{ count(onSale) }}</span><span class="metric-note">Lifetime and subscription</span></a>
    <a class="metric" href="/dash/apps"><span class="metric-label">Applications</span><span v-if="loading && apps === null" class="skeleton" style="height:28px;width:60px" /><span v-else class="metric-value">{{ count(apps) }}</span><span class="metric-note">Synchronized from AuthCenter</span></a>
    <a v-if="overview?.storage" class="metric" href="/dash/storage"><span class="metric-label">Stored by users</span><span class="metric-value">{{ bytes(overview.storage.logical_bytes) }}</span><span class="metric-note">Logical size, all Apps</span></a>
  </section>
  <div v-if="failed.length" class="callout" data-tone="warning"><AlertTriangle :size="18" aria-hidden="true" /><div class="callout-body">Some figures couldn’t be loaded ({{ failed.join(', ') }}). <button class="link-button" type="button" @click="load">Try again</button></div></div>

  <section class="split">
    <div class="stack">
      <div class="panel">
        <div class="panel-head"><div><h2>Recent orders</h2><p>Latest checkouts and their payment status</p></div><a class="btn btn-ghost btn-sm" href="/dash/orders">All orders <ArrowRight :size="14" aria-hidden="true" /></a></div>
        <div v-if="!orders" class="panel-body"><span v-for="n in 4" :key="n" class="skeleton" style="height:36px;margin-bottom:8px" /></div>
        <p v-else-if="!orders.length" class="panel-body muted">No orders yet.</p>
        <div v-else class="table-wrap flush"><table class="table"><thead><tr><th>Customer</th><th>Item</th><th class="num">Amount</th><th>Payment</th><th>Created</th></tr></thead>
          <tbody><tr v-for="order in orders.slice(0, 8)" :key="order.order_id">
            <td><a :href="'/dash/users?user=' + encodeURIComponent(order.user_uuid)">{{ personName(order.user_uuid) }}</a></td>
            <td>{{ order.product_name ?? order.app_id }}</td>
            <td class="num">{{ money(order.unit_amount, order.currency) }}</td>
            <td><StatusBadge :status="order.refunded_amount >= order.unit_amount ? 'refunded' : order.payment_status" /></td>
            <td class="nowrap subtle-text">{{ relative(order.created_at) }}</td>
          </tr></tbody></table></div>
      </div>
      <div v-if="audit" class="panel">
        <div class="panel-head"><div><h2>Recent administrator activity</h2></div><a class="btn btn-ghost btn-sm" href="/dash/audit">Audit log <ArrowRight :size="14" aria-hidden="true" /></a></div>
        <p v-if="!audit.length" class="panel-body muted">No administrative actions recorded yet.</p>
        <ul v-else style="list-style:none;margin:0;padding:0">
          <li v-for="item in audit" :key="item.id" class="attention-item" style="cursor:default"><span class="grow"><strong>{{ personName(item.actor) }}</strong> · {{ auditLabels[item.action] ?? item.action.replace(/[._]/g, ' ') }}<span v-if="item.subject" class="subtle-text"> · {{ personName(item.subject) }}</span></span><span class="subtle-text nowrap">{{ dateTime(item.recorded_at) }}</span></li>
        </ul>
      </div>
    </div>
    <div class="stack">
      <div v-if="hasScope('operations:read')" class="panel">
        <div class="panel-head"><div><h2>Needs attention</h2><p v-if="recon">Checked {{ relative(recon.checked_at) }}</p></div></div>
        <div v-if="!recon" class="panel-body"><span class="skeleton" style="height:80px" /></div>
        <div v-else-if="!attention.length" class="panel-body row" style="color:var(--success)"><CheckCircle2 :size="18" aria-hidden="true" />Nothing needs attention. Automated jobs retry most issues every five minutes.</div>
        <div v-else class="attention-list">
          <a v-for="[key, value] in attention" :key="key" class="attention-item" :href="checkInfo[key]?.[1] ?? '/dash/reconciliation'"><AlertTriangle :size="16" aria-hidden="true" :style="{ color: String(key).startsWith('storage_') ? 'var(--danger)' : 'var(--warning)' }" /><span>{{ checkInfo[key]?.[0] ?? key }}</span><span class="count">{{ value === null ? 'Unavailable' : value }}</span></a>
        </div>
      </div>
      <div v-if="health" class="panel">
        <div class="panel-head"><div><h2>Features</h2><p>Configuration only — see System health for checks</p></div></div>
        <div class="panel-body stack-sm">
          <div class="kv-row"><span>Stripe</span><span>{{ health.stripe.configured ? 'Configured (' + health.stripe.mode + ' mode)' : 'Not configured' }}</span></div>
          <div v-for="(value, key) in health.flags" :key="key" class="kv-row"><span>{{ String(key).replace(/_enabled$/, '').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) }}</span><StatusBadge :status="value ? 'enabled' : 'disabled'" /></div>
        </div>
      </div>
    </div>
  </section>
</template>
