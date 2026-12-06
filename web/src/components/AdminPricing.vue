<script setup lang="ts">
import { askConfirm, askReason } from '../lib/confirm';
import { computed, onMounted, ref } from 'vue';
import { adminGet, adminSend, describeError, formatAmount, formatBytes, formatEpoch } from '../lib/admin-api';

type Price = { version: number; currency: string; unit_amount: number; tax_behavior: string; created_by: string; reason: string; created_at: number };
type Effective = { ref: string; source: 'default' | 'override'; version: number; currency: string; unit_amount: number; tax_behavior: string };
type Product = { product_id: string; app_id: string; name: string; kind: string; generation: number; state: string; sale_enabled: boolean;
  active_price: { price_code: string; version: number; currency: string; unit_amount: number; pricing_ref: string | null } | null;
  effective_price: Effective | null; retire_after: number | null; retirement_state: string | null; provisioning_state: string | null };
type Override = { app_id: string; version: number; currency: string; unit_amount: number; tax_behavior: string; reason: string; created_at: number };

const props = defineProps<{ isOwner: boolean }>();
const products = ref<Product[] | null>(null);
const current = ref<Price | null>(null);
const loaded = ref(false);
const history = ref<Price[]>([]);
const currency = ref('hkd');
const error = ref('');
const message = ref('');
type Impact = { app: { app_id: string; access_model: string; status: string };
  entitlements: { active: number; users: number; permanent: number; by_source: Record<string, number> };
  subscriptions: { live: number; ending_at_period_end: number }; orders: { open_checkouts: number; paid_unfulfilled: number; paid: number };
  products: { product_id: string; state: string; sale_enabled: boolean }[]; plans: { plan_id: string; name: string; state: string }[];
  gifts: { signup_campaigns: { campaign_id: string; label: string }[]; pending_admin_gifts: number }; storage: { users: number; bytes: number }; generated_at: number };
const impact = ref<Impact | null>(null);
const impactError = ref('');
async function loadImpact(appId: string) {
  impactError.value = '';
  const result = await adminGet<Impact>(`/v1/admin/catalog/impact/${encodeURIComponent(appId)}`);
  if (result.ok) impact.value = result.data; else impactError.value = describeError(result.code);
  return result.ok ? result.data : null;
}
function impactSummary(value: Impact | null) {
  if (!value) return 'The impact preview is unavailable.';
  return `Impact for ${value.app.app_id}: ${value.entitlements.users} users with access (${value.entitlements.permanent} permanent), `
    + `${value.subscriptions.live} live subscriptions, ${value.orders.open_checkouts} open checkouts, `
    + `${value.gifts.signup_campaigns.length} signup gift campaigns and ${value.gifts.pending_admin_gifts} pending gifts include this App. Existing access is not revoked.`;
}
const amount = ref<number | null>(null);
const tax = ref('unspecified');
const reason = ref('');
const busy = ref(false);
const overrides = ref<Override[]>([]);
const overrideVersions = ref<Record<string, number>>({});
const overrideForm = ref({ app_id: '', amount: null as number | null, tax: 'unspecified', reason: '' });
const appIds = computed(() => [...new Set((products.value ?? []).map(product => product.app_id).filter(Boolean))].sort());
const overrideFor = (app: string) => overrides.value.find(item => item.app_id === app) ?? null;
// The live price differs from what the next provisioning would use (new default or override).
const priceOutdated = (product: Product) => Boolean(product.effective_price && product.active_price
  && (product.active_price.pricing_ref ?? `default:v${product.active_price.version}`) !== product.effective_price.ref);
const stateLabels: Record<string, string> = { draft: 'Not on sale', live: 'On sale', pending_retirement: 'Delisted (restorable)',
  retirement_executing: 'Retiring', retirement_unknown: 'Retirement needs review', archived: 'Archived', deleted: 'Deleted' };

async function load() {
  const [list, price, overrideList] = await Promise.all([
    adminGet<{ items: Product[] }>('/v1/admin/catalog/lifecycle'),
    adminGet<{ current: Price | null; history: Price[]; checkout_currency: string }>('/v1/admin/catalog/default-price'),
    adminGet<{ items: Override[]; latest_versions: Record<string, number> }>('/v1/admin/catalog/lifetime-overrides'),
  ]);
  if (overrideList.ok) { overrides.value = overrideList.data.items; overrideVersions.value = overrideList.data.latest_versions; }
  if (list.ok) products.value = list.data.items; else error.value = describeError(list.code);
  if (price.ok) { current.value = price.data.current; history.value = price.data.history; currency.value = price.data.checkout_currency; }
  if (price.ok && current.value && !amount.value) { amount.value = current.value.unit_amount / 100; tax.value = current.value.tax_behavior; }
  loaded.value = true;
}

async function saveDefault() {
  if (!amount.value || amount.value <= 0) { message.value = describeError('invalid_default_price'); return; }
  const minor = Math.round(amount.value * 100);
  if (!await askConfirm(`Existing products keep their current price until provisioned again.`, { title: `Set the default lifetime price to ${formatAmount(minor, currency.value)}?`, confirmLabel: 'Set default price' })) return;
  busy.value = true;
  const result = await adminSend('/v1/admin/catalog/default-price', 'POST', { currency: currency.value, unit_amount: minor,
    tax_behavior: tax.value, reason: reason.value, expected_version: current.value?.version ?? 0 });
  busy.value = false;
  message.value = result.ok ? 'Default lifetime price saved.' : describeError(result.code);
  if (result.ok) { amount.value = null; reason.value = ''; }
  await load();
}

async function saveOverride(clear = false) {
  const form = overrideForm.value;
  const app = form.app_id;
  if (!app) return;
  const minor = clear ? null : Math.round((form.amount ?? 0) * 100);
  if (!clear && (!minor || minor <= 0)) { message.value = describeError('invalid_lifetime_override'); return; }
  const expected = overrideVersions.value[app] ?? 0;
  if (!await askConfirm(clear ? 'The next provisioning uses the default price.'
    : 'Existing sales and grants are unchanged; use “Apply price” to update the live product.',
    { title: clear ? `Remove the price override for ${app}?` : `Set the lifetime price for ${app} to ${formatAmount(minor!, currency.value)}?`, confirmLabel: clear ? 'Remove override' : 'Save price' })) return;
  busy.value = true;
  const result = await adminSend<{ version: number }>('/v1/admin/catalog/lifetime-overrides', 'POST', clear
    ? { app_id: app, unit_amount: null, reason: form.reason, expected_version: expected }
    : { app_id: app, currency: currency.value, unit_amount: minor, tax_behavior: form.tax, reason: form.reason, expected_version: expected });
  busy.value = false;
  message.value = result.ok ? (clear ? 'Override removed.' : 'Override saved.') : describeError(result.code);
  if (result.ok) overrideForm.value = { app_id: '', amount: null, tax: 'unspecified', reason: '' };
  await load();
}
async function setSale(product: Product, enabled: boolean) {
  const preview = enabled ? '' : '\n\n' + impactSummary(await loadImpact(product.app_id));
  const why = await askReason(enabled ? 'Users can buy this product again.' : 'It disappears from the store and open checkouts are closed. Existing purchases are unaffected.' + preview,
    { title: enabled ? 'Resume sales?' : 'Stop selling this product?', confirmLabel: enabled ? 'Resume sales' : 'Stop selling', tone: enabled ? undefined : 'danger' });
  if (!why) return;
  const result = await adminSend(`/v1/admin/catalog/lifecycle/${encodeURIComponent(product.product_id)}/sale`, 'POST', { enabled, reason: why });
  message.value = result.ok ? (enabled ? 'Product is on sale.' : 'Product is hidden from sale.') : describeError(result.code);
  await load();
}

async function act(product: Product, action: 'provision' | 'retire' | 'restore') {
  const prompts = { provision: 'Provision this product in Stripe at its current price and put it on sale?', retire: 'Delist this product now? It can be restored for 15 days.', restore: 'Restore this product to sale?' };
  const preview = action === 'retire' ? '\n\n' + impactSummary(await loadImpact(product.app_id)) : '';
  const why = await askReason(prompts[action] + preview, { title: action === 'provision' ? 'Publish to Stripe?' : action === 'retire' ? 'Delist this product?' : 'Restore this product?',
    confirmLabel: action === 'provision' ? 'Publish' : action === 'retire' ? 'Delist' : 'Restore', tone: action === 'retire' ? 'danger' : undefined });
  if (!why) return;
  const result = await adminSend<{ state?: string; reason?: string }>(`/v1/admin/catalog/lifecycle/${encodeURIComponent(product.product_id)}/${action}`, 'POST', { reason: why });
  if (!result.ok) message.value = describeError(result.code);
  else if (result.data.state === 'configuration_required') message.value = result.data.reason === 'default_price_missing' ? 'Set a default lifetime price first.' : 'Stripe is not configured for this deployment.';
  else message.value = 'Product updated.';
  await load();
}
onMounted(load);
</script>

<template>
  <section class="section-stack">
    <article class="ui-card section-stack" aria-labelledby="default-price">
      <h2 id="default-price">Default lifetime price</h2>
      <p v-if="current">Current: <strong>{{ formatAmount(current.unit_amount, current.currency) }}</strong> (version {{ current.version }}, tax {{ current.tax_behavior }}, set {{ formatEpoch(current.created_at) }})</p>
      <p v-else-if="!loaded" class="muted" role="status">Loading prices…</p>
      <p v-else class="muted">No default price has been set. Lifetime products cannot go on sale until the Owner sets one.</p>
      <p class="muted">New lifetime Apps are provisioned automatically at the current default. Changing it never alters existing products, completed purchases or granted access.</p>
      <form v-if="props.isOwner" class="section-stack" @submit.prevent="saveDefault">
        <div class="admin-grid">
          <label>Amount ({{ currency.toUpperCase() }}) <input v-model.number="amount" class="ui-input" type="number" min="0.01" step="0.01" required></label>
          <label>Tax behavior <select v-model="tax" class="ui-input"><option value="unspecified">Use Stripe account default</option><option value="inclusive">Inclusive</option><option value="exclusive">Exclusive</option></select></label>
        </div>
        <label>Audit reason <input v-model="reason" class="ui-input" required minlength="3" maxlength="300"></label>
        <button class="ui-button-primary" type="submit" :disabled="busy">Save new default price</button>
      </form>
      <p v-else class="muted">Only the platform Owner can change the default price.</p>
      <details v-if="history.length > 1"><summary>Price history</summary>
        <ul class="plain-list"><li v-for="item in history" :key="item.version">v{{ item.version }} · {{ formatAmount(item.unit_amount, item.currency) }} · {{ item.reason }} · {{ formatEpoch(item.created_at) }}</li></ul>
      </details>
    </article>

    <article class="ui-card section-stack" aria-labelledby="override-heading">
      <h2 id="override-heading">App price overrides</h2>
      <p class="muted">Give an individual App its own lifetime price. It applies the next time the product is provisioned; use “Apply price” below to update a product already on sale.</p>
      <div v-if="overrides.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>App</th><th>Override</th><th>Version</th><th>Reason</th></tr></thead>
          <tbody><tr v-for="item in overrides" :key="item.app_id"><td>{{ item.app_id }}</td><td>{{ formatAmount(item.unit_amount, item.currency) }}</td><td>v{{ item.version }}</td><td>{{ item.reason }}</td></tr></tbody></table>
      </div>
      <p v-else-if="loaded" class="muted">No overrides. Every App uses the default lifetime price.</p>
      <form v-if="props.isOwner" class="section-stack" @submit.prevent="saveOverride(false)">
        <div class="admin-grid">
          <label>App <select v-model="overrideForm.app_id" class="ui-input" required>
            <option value="" disabled>Select an App</option><option v-for="app in appIds" :key="app" :value="app">{{ app }}</option></select></label>
          <label>Amount ({{ currency.toUpperCase() }}) <input v-model.number="overrideForm.amount" class="ui-input" type="number" min="0.01" step="0.01"></label>
          <label>Tax behavior <select v-model="overrideForm.tax" class="ui-input"><option value="unspecified">Use Stripe account default</option><option value="inclusive">Inclusive</option><option value="exclusive">Exclusive</option></select></label>
        </div>
        <label>Audit reason <input v-model="overrideForm.reason" class="ui-input" required minlength="3" maxlength="300"></label>
        <div class="inline-form">
          <button class="ui-button-primary" type="submit" :disabled="busy || !overrideForm.app_id || !overrideForm.amount">Save override</button>
          <button v-if="overrideForm.app_id && overrideFor(overrideForm.app_id)" class="ui-button-ghost" type="button" :disabled="busy" @click="saveOverride(true)">Remove override</button>
        </div>
      </form>
    </article>

    <article class="ui-card section-stack" aria-labelledby="lifecycle-heading">
      <h2 id="lifecycle-heading">Product lifecycle</h2>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!products" role="status">Loading products…</p>
      <div v-else-if="products.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>Product</th><th>App</th><th>Price</th><th>Next price</th><th>Sale</th><th>Status</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody><tr v-for="product in products" :key="product.product_id">
            <td>{{ product.name }} <small class="muted">({{ product.kind.replace('_', ' ') }})</small></td>
            <td>{{ product.app_id }}</td>
            <td>{{ product.active_price ? formatAmount(product.active_price.unit_amount, product.active_price.currency) : '—' }}</td>
            <td>{{ product.effective_price ? formatAmount(product.effective_price.unit_amount, product.effective_price.currency) : '—' }}
              <small v-if="product.effective_price" class="muted">({{ product.effective_price.source === 'override' ? 'App override' : 'default' }})</small></td>
            <td><span class="status-pill" :class="product.sale_enabled ? 'status-pill--success' : 'status-pill--primary'">{{ product.sale_enabled ? 'Public' : 'Hidden' }}</span></td>
            <td><span class="status-pill" :class="product.state === 'live' ? 'status-pill--success' : product.state.startsWith('retirement') ? 'status-pill--danger' : 'status-pill--warning'">{{ stateLabels[product.state] ?? product.state }}</span>
              <small v-if="product.state === 'pending_retirement' && product.retire_after" class="muted"> · final {{ formatEpoch(product.retire_after) }}</small></td>
            <td class="row-actions">
              <button v-if="product.state === 'draft' && product.kind === 'lifetime_access'" class="ui-button-secondary" type="button" @click="act(product, 'provision')">Put on sale</button>
              <button v-if="product.state === 'live' && priceOutdated(product)" class="ui-button-ghost" type="button" @click="act(product, 'provision')">Apply price</button>
              <button v-if="['draft', 'live'].includes(product.state)" class="ui-button-ghost" type="button" @click="setSale(product, !product.sale_enabled)">{{ product.sale_enabled ? 'Hide from sale' : 'Make public' }}</button>
              <button v-if="['draft', 'live'].includes(product.state)" class="ui-button-ghost" type="button" @click="act(product, 'retire')">Delist</button>
              <button v-if="product.state === 'pending_retirement'" class="ui-button-ghost" type="button" @click="act(product, 'restore')">Restore</button>
              <button class="ui-button-ghost" type="button" @click="loadImpact(product.app_id)">Impact</button>
            </td>
          </tr></tbody></table>
      </div>
      <p v-else-if="loaded" class="muted">No products yet. Registering a lifetime App in AuthCenter creates its product here.</p>
      <p v-if="message" role="status">{{ message }}</p>
    </article>

    <article v-if="impact || impactError" class="ui-card section-stack" aria-labelledby="impact-heading" aria-live="polite">
      <div class="inline-form spread"><h2 id="impact-heading">Commercial impact{{ impact ? ' · ' + impact.app.app_id : '' }}</h2>
        <button class="ui-button-ghost" type="button" @click="impact = null; impactError = ''">Close</button></div>
      <p v-if="impactError" role="alert">{{ impactError }}</p>
      <template v-else-if="impact">
        <p class="muted">Read-only preview of what changes to this App's products, prices or sale state touch. Delisting or hiding never revokes existing access. Generated {{ formatEpoch(impact.generated_at) }}.</p>
        <div class="table-wrap" tabindex="0"><table class="data-table"><tbody>
          <tr><th scope="row">Access model</th><td>{{ impact.app.access_model }} ({{ impact.app.status }})</td></tr>
          <tr><th scope="row">Users with access</th><td>{{ impact.entitlements.users }} · {{ impact.entitlements.permanent }} permanent · {{ Object.entries(impact.entitlements.by_source).map(([k, v]) => k.replace(/_/g, ' ') + ' ' + v).join(', ') || 'none' }}</td></tr>
          <tr><th scope="row">Subscriptions</th><td>{{ impact.subscriptions.live }} live · {{ impact.subscriptions.ending_at_period_end }} ending at period end</td></tr>
          <tr><th scope="row">Orders</th><td>{{ impact.orders.open_checkouts }} open checkouts · {{ impact.orders.paid_unfulfilled }} paid awaiting fulfilment · {{ impact.orders.paid }} paid</td></tr>
          <tr><th scope="row">Products</th><td>{{ impact.products.map(item => item.product_id + ' (' + (stateLabels[item.state] ?? item.state) + (item.sale_enabled ? '' : ', hidden') + ')').join(', ') || 'none' }}</td></tr>
          <tr><th scope="row">Subscription plans</th><td>{{ impact.plans.map(item => item.name + ' (' + item.state + ')').join(', ') || 'none' }}</td></tr>
          <tr><th scope="row">Gifts</th><td>{{ impact.gifts.signup_campaigns.length }} enabled signup campaigns{{ impact.gifts.signup_campaigns.length ? ' (' + impact.gifts.signup_campaigns.map(item => item.label).join(', ') + ')' : '' }} · {{ impact.gifts.pending_admin_gifts }} pending gifts</td></tr>
          <tr><th scope="row">Storage</th><td>{{ impact.storage.users }} users · {{ formatBytes(impact.storage.bytes) }}</td></tr>
        </tbody></table></div>
      </template>
    </article>
  </section>
</template>
