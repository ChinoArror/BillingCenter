<script setup lang="ts">
import { useFieldErrors } from '../../lib/forms';
import { onMounted, ref } from 'vue';
import { History, Info, Pencil, Plus, Tag } from '@lucide/vue';
import { adminGet, adminSend, describeError } from '../../lib/admin-api';
import { askReason } from '../../lib/confirm';
import { isOwner } from '../../lib/session';
import { bytes, dateTime, moneyExact, parseAmount } from '../../lib/format';
import { loadApps, appName, type AdminApp } from '../../lib/admin-data';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiField from '../../components/ui/UiField.vue';
import UiSelect from '../../components/ui/UiSelect.vue';
import AppPicker from '../../components/ui/AppPicker.vue';

type Price = { version: number; currency: string; unit_amount: number; tax_behavior: string; created_by: string; reason: string; created_at: number };
type Effective = { ref: string; source: 'default' | 'override'; version: number; currency: string; unit_amount: number; tax_behavior: string };
type Product = { product_id: string; app_id: string; name: string; kind: string; generation: number; state: string; sale_enabled: boolean;
  active_price: { price_code: string; version: number; currency: string; unit_amount: number; pricing_ref: string | null } | null;
  effective_price: Effective | null; retire_after: number | null; retirement_state: string | null; provisioning_state: string | null };
type Override = { app_id: string; version: number; currency: string; unit_amount: number; tax_behavior: string; reason: string; created_at: number };
type Impact = { entitlements: { users: number; permanent: number }; subscriptions: { live: number }; orders: { open_checkouts: number }; gifts: { signup_campaigns: unknown[]; pending_admin_gifts: number }; storage: { users: number; bytes: number } };
const products = ref<Product[] | null>(null);
const current = ref<Price | null>(null);
const history = ref<Price[]>([]);
const currency = ref('hkd');
const overrides = ref<Override[]>([]);
const versions = ref<Record<string, number>>({});
const apps = ref<AdminApp[]>([]);
const error = ref('');
const busy = ref(false);
const drawer = ref<'' | 'default' | 'override' | 'history'>('');
const form = ref({ app: null as string | null, amount: '', tax: 'unspecified', reason: '' });
const errors = useFieldErrors();
const taxOptions = [{ value: 'unspecified', label: 'Use the Stripe account default' }, { value: 'inclusive', label: 'Tax included in the price' }, { value: 'exclusive', label: 'Tax added at checkout' }];
const taxLabel = (value: string) => taxOptions.find(option => option.value === value)?.label ?? value;
const outdated = (product: Product) => Boolean(product.effective_price && product.active_price && (product.active_price.pricing_ref ?? `default:v${product.active_price.version}`) !== product.effective_price.ref);
const lifetimeEligible = (app: AdminApp) => app.access_model !== 'lifetime' ? 'Only lifetime Apps use the lifetime price' : true as const;

async function load() {
  const [list, price, overrideList] = await Promise.all([
    adminGet<{ items: Product[] }>('/v1/admin/catalog/lifecycle'),
    adminGet<{ current: Price | null; history: Price[]; checkout_currency: string }>('/v1/admin/catalog/default-price'),
    adminGet<{ items: Override[]; latest_versions: Record<string, number> }>('/v1/admin/catalog/lifetime-overrides'),
  ]);
  if (list.ok) products.value = list.data.items; else error.value = describeError(list.code);
  if (price.ok) { current.value = price.data.current; history.value = price.data.history; currency.value = price.data.checkout_currency; }
  if (overrideList.ok) { overrides.value = overrideList.data.items; versions.value = overrideList.data.latest_versions; }
}
function openDefault() { form.value = { app: null, amount: current.value ? String(current.value.unit_amount / 100) : '', tax: current.value?.tax_behavior ?? 'unspecified', reason: '' }; errors.value = {}; drawer.value = 'default'; }
function openOverride(app: string | null = null) {
  const existing = overrides.value.find(item => item.app_id === app);
  form.value = { app, amount: existing ? String(existing.unit_amount / 100) : '', tax: existing?.tax_behavior ?? 'unspecified', reason: '' }; errors.value = {}; drawer.value = 'override';
}
function check(needApp: boolean) {
  const e: Record<string, string> = {};
  if (needApp && !form.value.app) e.app = 'Choose the App.';
  const minor = parseAmount(form.value.amount);
  if (!minor || minor <= 0) e.amount = 'Enter a price greater than 0, for example 120 or 99.90.';
  if (form.value.reason.trim().length < 3) e.reason = 'Enter an audit reason of at least 3 characters.';
  errors.value = e;
  return Object.keys(e).length ? null : minor;
}
async function saveDefault() {
  const minor = check(false);
  if (!minor) return;
  busy.value = true;
  const result = await adminSend('/v1/admin/catalog/default-price', 'POST', { currency: currency.value, unit_amount: minor, tax_behavior: form.value.tax, reason: form.value.reason.trim(), expected_version: current.value?.version ?? 0 });
  busy.value = false;
  if (!result.ok) { errors.value = { form: describeError(result.code) }; return; }
  toast(`Default lifetime price set to ${moneyExact(minor, currency.value)}.`);
  drawer.value = ''; await load();
}
async function saveOverride(clear = false) {
  const minor = clear ? null : check(true);
  if (!clear && !minor) return;
  if (clear && form.value.reason.trim().length < 3) { errors.value = { reason: 'Enter an audit reason of at least 3 characters.' }; return; }
  const app = form.value.app!;
  busy.value = true;
  const result = await adminSend('/v1/admin/catalog/lifetime-overrides', 'POST', clear ? { app_id: app, unit_amount: null, reason: form.value.reason.trim(), expected_version: versions.value[app] ?? 0 }
    : { app_id: app, currency: currency.value, unit_amount: minor, tax_behavior: form.value.tax, reason: form.value.reason.trim(), expected_version: versions.value[app] ?? 0 });
  busy.value = false;
  if (!result.ok) { errors.value = { form: describeError(result.code) }; return; }
  toast(clear ? `${appName(apps.value, app)} now uses the default price.` : `${appName(apps.value, app)} price saved. Use “Apply price” to update the product on sale.`);
  drawer.value = ''; await load();
}
async function impactText(appId: string) {
  const result = await adminGet<Impact>('/v1/admin/catalog/impact/' + encodeURIComponent(appId));
  if (!result.ok) return '\n\nThe impact preview is unavailable.';
  const i = result.data;
  return `\n\nImpact for ${appName(apps.value, appId)}: ${i.entitlements.users} people with access (${i.entitlements.permanent} permanent), ${i.subscriptions.live} live subscriptions, ${i.orders.open_checkouts} open checkouts, ${i.gifts.signup_campaigns.length} signup campaigns, ${i.storage.users} people storing ${bytes(i.storage.bytes)}. Existing access is never revoked.`;
}
async function act(product: Product, action: 'provision' | 'retire' | 'restore' | 'hide' | 'show') {
  const copy = {
    provision: [product.state === 'live' ? 'Apply the new price?' : 'Put this product on sale?', product.state === 'live' ? `New buyers pay ${product.effective_price ? moneyExact(product.effective_price.unit_amount, product.effective_price.currency) : 'the new price'}. Past purchases are unchanged.` : 'Creates the Stripe product and price and lists it in the store.', product.state === 'live' ? 'Apply price' : 'Put on sale', undefined],
    retire: ['Delist this product?', 'It leaves the store now and open checkouts close. You can restore it for 15 days.', 'Delist', 'danger'],
    restore: ['Restore this product?', 'It returns to the store at its current price.', 'Restore', undefined],
    hide: ['Hide from the store?', 'Open checkouts close and the product disappears from the store. Existing purchases are unaffected.', 'Hide', 'danger'],
    show: ['Show in the store again?', 'Customers can buy it again.', 'Show in store', undefined],
  }[action];
  const extra = action === 'retire' || action === 'hide' ? await impactText(product.app_id) : '';
  const reason = await askReason(copy[1] + extra, { title: copy[0]!, confirmLabel: copy[2]!, tone: copy[3] as 'danger' | undefined });
  if (!reason) return;
  const path = action === 'hide' || action === 'show' ? `/v1/admin/catalog/lifecycle/${encodeURIComponent(product.product_id)}/sale` : `/v1/admin/catalog/lifecycle/${encodeURIComponent(product.product_id)}/${action}`;
  const result = await adminSend<{ state?: string; reason?: string }>(path, 'POST', action === 'hide' || action === 'show' ? { enabled: action === 'show', reason } : { reason });
  if (!result.ok) toast(describeError(result.code), 'error');
  else if (result.data.state === 'configuration_required') toast(result.data.reason === 'default_price_missing' ? 'Set a default lifetime price first.' : 'Stripe is not configured for this deployment.', 'error');
  else toast('Product updated.');
  await load();
}
const productState = (product: Product) => product.state === 'live' && !product.sale_enabled ? 'Hidden' : undefined;
onMounted(async () => { await load(); apps.value = await loadApps().catch(() => []); });
</script>

<template>
  <PageHeader title="Prices" description="The default lifetime price, App-specific prices, and which products are on sale. Price changes never affect completed purchases." />
  <section class="grid-2">
    <article class="panel">
      <div class="panel-head"><div><h2>Default lifetime price</h2><p>Used by every lifetime App without its own price</p></div>
        <span class="row"><button v-if="history.length > 1" type="button" class="btn btn-ghost btn-sm" @click="drawer = 'history'"><History :size="14" aria-hidden="true" />History</button>
          <button v-if="isOwner" type="button" class="btn btn-secondary btn-sm" @click="openDefault"><Pencil :size="14" aria-hidden="true" />Change</button></span></div>
      <div class="panel-body">
        <template v-if="current"><div class="metric-value">{{ moneyExact(current.unit_amount, current.currency) }}</div>
          <p class="subtle-text">{{ taxLabel(current.tax_behavior) }} · version {{ current.version }} · set {{ dateTime(current.created_at) }}</p></template>
        <p v-else-if="products !== null" class="callout" data-tone="warning">No default price yet. Lifetime products can’t go on sale until the Owner sets one.</p>
        <span v-else class="skeleton" style="height:40px;width:160px" />
        <p v-if="!isOwner" class="subtle-text" style="margin-top:8px">Only the platform Owner can change prices.</p>
      </div>
    </article>
    <article class="panel">
      <div class="panel-head"><div><h2>App prices</h2><p>Override the default for individual lifetime Apps</p></div><button v-if="isOwner" type="button" class="btn btn-secondary btn-sm" @click="openOverride()"><Plus :size="14" aria-hidden="true" />Set an App price</button></div>
      <p v-if="!overrides.length" class="panel-body muted">No App-specific prices. Every lifetime App uses the default.</p>
      <div v-else class="table-wrap flush"><table class="table"><thead><tr><th>App</th><th class="num">Price</th><th>Version</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="item in overrides" :key="item.app_id"><td>{{ appName(apps, item.app_id) }}</td><td class="num">{{ moneyExact(item.unit_amount, item.currency) }}</td><td>v{{ item.version }}</td>
          <td class="actions"><button v-if="isOwner" type="button" class="btn btn-ghost btn-sm" @click="openOverride(item.app_id)">Edit</button></td></tr></tbody></table></div>
    </article>
  </section>

  <section class="panel">
    <div class="panel-head"><div><h2>Products</h2><p>What is on sale and at which price. “New price” shows what applying the current price settings would charge.</p></div></div>
    <p v-if="error" class="panel-body field-error" role="alert">{{ error }}</p>
    <div v-else-if="products === null" class="panel-body"><span v-for="n in 3" :key="n" class="skeleton" style="height:40px;margin-bottom:8px" /></div>
    <EmptyState v-else-if="!products.length" :icon="Tag" title="No products yet" description="Registering a lifetime App in AuthCenter creates its product here." />
    <div v-else class="table-wrap flush"><table class="table">
      <thead><tr><th>Product</th><th class="num">Current price</th><th class="num">New price</th><th>Status</th><th class="actions">Actions</th></tr></thead>
      <tbody><tr v-for="product in products" :key="product.product_id">
        <td><div class="cell-main"><span>{{ product.name }}</span><span>{{ product.kind === 'lifetime_access' ? 'Lifetime' : 'Subscription' }} · {{ appName(apps, product.app_id) }}</span></div></td>
        <td class="num">{{ product.active_price ? moneyExact(product.active_price.unit_amount, product.active_price.currency) : '—' }}</td>
        <td class="num"><template v-if="product.effective_price">{{ moneyExact(product.effective_price.unit_amount, product.effective_price.currency) }}<div class="subtle-text">{{ product.effective_price.source === 'override' ? 'App price' : 'Default' }}</div></template><template v-else>—</template></td>
        <td><StatusBadge :status="product.state" :label="productState(product)" /><div v-if="product.state === 'pending_retirement' && product.retire_after" class="subtle-text">Final {{ dateTime(product.retire_after) }}</div></td>
        <td class="actions"><span class="row" style="justify-content:flex-end;flex-wrap:nowrap">
          <button v-if="product.state === 'draft' && product.kind === 'lifetime_access'" type="button" class="btn btn-primary btn-sm" @click="act(product, 'provision')">Put on sale</button>
          <button v-if="product.state === 'live' && outdated(product)" type="button" class="btn btn-secondary btn-sm" @click="act(product, 'provision')">Apply price</button>
          <button v-if="['draft', 'live'].includes(product.state)" type="button" class="btn btn-ghost btn-sm" @click="act(product, product.sale_enabled ? 'hide' : 'show')">{{ product.sale_enabled ? 'Hide' : 'Show in store' }}</button>
          <button v-if="['draft', 'live'].includes(product.state)" type="button" class="btn btn-danger-ghost btn-sm" @click="act(product, 'retire')">Delist</button>
          <button v-if="product.state === 'pending_retirement'" type="button" class="btn btn-secondary btn-sm" @click="act(product, 'restore')">Restore</button>
        </span></td>
      </tr></tbody></table></div>
  </section>

  <UiDrawer :open="drawer === 'default' || drawer === 'override'" :title="drawer === 'default' ? 'Change the default lifetime price' : 'Set an App price'" :description="drawer === 'default' ? 'Applies to lifetime Apps without their own price, the next time their product is put on sale or its price is applied.' : 'Applies the next time this App’s product is put on sale or you choose “Apply price”.'" :busy="busy" @close="drawer = ''">
    <p v-if="errors.form" class="callout" data-tone="danger" role="alert">{{ errors.form }}</p>
    <UiField v-if="drawer === 'override'" label="App" required :error="errors.app" v-slot="{ id, describedby, invalid }"><AppPicker v-model="form.app" :apps="apps" :eligible="lifetimeEligible" :input-id="id" :describedby="describedby" :invalid="invalid" /></UiField>
    <UiField :label="'Price (' + currency.toUpperCase() + ')'" hint="One-time price. Use a dot for cents, for example 99.90." required :error="errors.amount" v-slot="{ id, describedby, invalid }">
      <div class="input-affix" style="max-width:14rem"><span class="affix">{{ currency.toUpperCase() }}</span><input :id="id" v-model="form.amount" class="input" inputmode="decimal" :aria-describedby="describedby" :aria-invalid="invalid"></div>
    </UiField>
    <UiField label="Tax" hint="How Stripe treats tax for this price. Use the account default unless your accountant advised otherwise." required v-slot="{ id }"><UiSelect :id="id" v-model="form.tax" :options="taxOptions" label="Tax" /></UiField>
    <div class="callout" data-tone="neutral"><Info :size="18" aria-hidden="true" /><div class="callout-body"><span>Completed purchases and existing access never change. Customers in an open checkout keep the price they started with.</span></div></div>
    <UiField label="Audit reason" hint="Example: “Price review approved on 1 Dec”." required :error="errors.reason" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.reason" data-suggest="Approved price update" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
    <template #footer>
      <button v-if="drawer === 'override' && form.app && overrides.some(o => o.app_id === form.app)" type="button" class="btn btn-danger-ghost" :disabled="busy" @click="saveOverride(true)">Use the default instead</button>
      <button type="button" class="btn btn-secondary" :disabled="busy" @click="drawer = ''">Cancel</button>
      <button type="button" class="btn btn-primary" :disabled="busy" @click="drawer === 'default' ? saveDefault() : saveOverride()"><span v-if="busy" class="spinner" aria-hidden="true" />Save price</button>
    </template>
  </UiDrawer>
  <UiDrawer :open="drawer === 'history'" title="Default price history" @close="drawer = ''">
    <div class="list"><div v-for="item in history" :key="item.version" class="list-row"><span class="list-row-main"><span>{{ moneyExact(item.unit_amount, item.currency) }} · v{{ item.version }}</span><span>{{ item.reason }} · {{ dateTime(item.created_at) }}</span></span></div></div>
  </UiDrawer>
</template>
