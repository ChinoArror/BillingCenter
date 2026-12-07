<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { AppWindow, ExternalLink, RefreshCw, Search } from '@lucide/vue';
import { adminGet, describeError } from '../../lib/admin-api';
import { accountOrigin, hasScope } from '../../lib/session';
import { accessModelLabel, bytes, count, dateTime, relative } from '../../lib/format';
import { invalidate, loadApps, type AdminApp } from '../../lib/admin-data';
import PageHeader from '../../components/ui/PageHeader.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import AppIdentity from '../../components/AppIdentity.vue';

// Apps are registered in AuthCenter and synchronized here. Billing decides commercial setup (products, prices, plans).
type Impact = { app: { app_id: string; access_model: string; status: string }; entitlements: { active: number; users: number; permanent: number; by_source: Record<string, number> };
  subscriptions: { live: number; ending_at_period_end: number }; orders: { open_checkouts: number; paid_unfulfilled: number; paid: number };
  products: { product_id: string; state: string; sale_enabled: boolean }[]; plans: { plan_id: string; name: string; state: string }[];
  gifts: { signup_campaigns: { campaign_id: string; label: string }[]; pending_admin_gifts: number }; storage: { users: number; bytes: number }; generated_at: number };
const apps = ref<AdminApp[] | null>(null);
const error = ref('');
const loading = ref(false);
const fetchedAt = ref<number | null>(null);
const query = ref('');
const selected = ref<AdminApp | null>(null);
const impact = ref<Impact | null>(null);
const impactError = ref('');
const rows = computed(() => (apps.value ?? []).filter(app => !query.value.trim() || (app.display_name ?? '').toLowerCase().includes(query.value.toLowerCase()) || app.app_id.includes(query.value.toLowerCase())));
const nextStep = (app: AdminApp) => app.pending_tasks.includes('lifetime') ? { text: 'Put the lifetime product on sale', href: '/dash/prices' } : app.pending_tasks.includes('custom') ? { text: 'Configure custom products', href: '/dash/products' }
  : app.access_model === 'subscription' && !app.live_products ? { text: 'Create a subscription plan', href: '/dash/subscriptions' } : null;
async function load() {
  loading.value = true; error.value = ''; invalidate('apps');
  try { apps.value = await loadApps(); fetchedAt.value = Date.now(); } catch (e) { error.value = describeError((e as Error).message); }
  loading.value = false;
}
async function open(app: AdminApp) {
  selected.value = app; impact.value = null; impactError.value = '';
  if (!hasScope('catalog:write')) return;
  const result = await adminGet<Impact>('/v1/admin/catalog/impact/' + encodeURIComponent(app.app_id));
  if (result.ok) impact.value = result.data; else impactError.value = describeError(result.code);
}
onMounted(load);
</script>

<template>
  <PageHeader title="Applications" description="Apps registered in AuthCenter and synchronized to Billing, with their commercial model and what still needs setting up.">
    <span v-if="fetchedAt" class="freshness">Synchronized list loaded {{ relative(fetchedAt) }}</span>
    <button type="button" class="btn btn-secondary btn-sm" :disabled="loading" @click="load"><RefreshCw :size="14" aria-hidden="true" />Reload</button>
    <a class="btn btn-ghost btn-sm" :href="accountOrigin + '/dash?tab=apps'">Register Apps in AuthCenter <ExternalLink :size="13" aria-hidden="true" /></a>
  </PageHeader>
  <div class="toolbar"><label class="search"><span class="sr-only">Search Apps</span><Search :size="16" aria-hidden="true" /><input v-model="query" class="input" type="search" placeholder="Search by name or App ID"></label></div>
  <p v-if="error" class="callout" data-tone="danger" role="alert">{{ error }} <button class="link-button" type="button" @click="load">Try again</button></p>
  <div v-else-if="apps === null" class="stack-sm"><span v-for="n in 4" :key="n" class="skeleton" style="height:44px" /></div>
  <EmptyState v-else-if="!apps.length" :icon="AppWindow" title="No Apps synchronized yet" description="Register an App in AuthCenter. It appears here once AuthCenter has synchronized it to Billing (usually within a minute)." />
  <div v-else class="table-wrap"><table class="table">
    <thead><tr><th>App</th><th>Access model</th><th>Status</th><th class="num">People with access</th><th class="num">Products on sale</th><th>Storage</th><th>Next step</th></tr></thead>
    <tbody><tr v-for="app in rows" :key="app.app_id">
      <td><button type="button" class="row-button" @click="open(app)"><AppIdentity :app-id="app.app_id" :name="app.display_name" :sub="app.app_id" :size="30" /></button></td>
      <td>{{ accessModelLabel[app.access_model] ?? app.access_model }}</td><td><StatusBadge :status="app.status" /></td>
      <td class="num">{{ count(app.active_entitlements) }}</td><td class="num">{{ count(app.live_products) }}</td>
      <td>{{ app.storage_enabled ? 'Enabled' : '—' }}</td>
      <td><a v-if="nextStep(app)" :href="nextStep(app)!.href" class="badge" data-tone="warning" style="text-decoration:none">{{ nextStep(app)!.text }}</a><span v-else class="subtle-text">Ready</span></td>
    </tr></tbody></table></div>

  <UiDrawer :open="!!selected" :title="selected?.display_name ?? selected?.app_id ?? 'App'" :description="selected ? selected.app_id + ' · registry version ' + selected.registry_version : ''" @close="selected = null">
    <template v-if="selected">
      <div class="subtle-box">
        <div class="kv-row"><span>Access model</span><span>{{ accessModelLabel[selected.access_model] }}</span></div>
        <div class="kv-row"><span>Status</span><StatusBadge :status="selected.status" /></div>
        <div class="kv-row"><span>Storage</span><span>{{ selected.storage_enabled ? 'Enabled (policy ' + selected.storage_policy_id + ')' : 'Not used' }}</span></div>
      </div>
      <h3 style="font-size:var(--text-md)">Commercial impact</h3>
      <p v-if="!hasScope('catalog:write')" class="muted">Catalog permission is needed to see the commercial impact.</p>
      <p v-else-if="impactError" class="field-error" role="alert">{{ impactError }}</p>
      <div v-else-if="!impact" class="skeleton" style="height:140px" />
      <div v-else class="subtle-box">
        <div class="kv-row"><span>People with access</span><span>{{ impact.entitlements.users }} ({{ impact.entitlements.permanent }} permanent)</span></div>
        <div class="kv-row"><span>Live subscriptions</span><span>{{ impact.subscriptions.live }} · {{ impact.subscriptions.ending_at_period_end }} ending</span></div>
        <div class="kv-row"><span>Orders</span><span>{{ impact.orders.paid }} paid · {{ impact.orders.open_checkouts }} open checkouts</span></div>
        <div class="kv-row"><span>Signup campaigns</span><span>{{ impact.gifts.signup_campaigns.map(c => c.label).join(', ') || 'None' }}</span></div>
        <div class="kv-row"><span>Stored data</span><span>{{ impact.storage.users }} people · {{ bytes(impact.storage.bytes) }}</span></div>
        <p class="subtle-text" style="margin-top:8px">Read-only. Changing products or prices never revokes existing access. Generated {{ dateTime(impact.generated_at) }}.</p>
      </div>
    </template>
    <template #footer><a v-if="selected && nextStep(selected)" class="btn btn-primary" :href="nextStep(selected)!.href">{{ nextStep(selected)!.text }}</a><button type="button" class="btn btn-secondary" @click="selected = null">Close</button></template>
  </UiDrawer>
</template>
