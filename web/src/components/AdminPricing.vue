<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { adminGet, adminSend, describeError, formatAmount, formatEpoch } from '../lib/admin-api';

type Price = { version: number; currency: string; unit_amount: number; tax_behavior: string; created_by: string; reason: string; created_at: number };
type Product = { product_id: string; app_id: string; name: string; kind: string; generation: number; state: string;
  active_price: { price_code: string; version: number; currency: string; unit_amount: number } | null;
  retire_after: number | null; retirement_state: string | null; provisioning_state: string | null };

const props = defineProps<{ isOwner: boolean }>();
const products = ref<Product[] | null>(null);
const current = ref<Price | null>(null);
const history = ref<Price[]>([]);
const currency = ref('hkd');
const error = ref('');
const message = ref('');
const amount = ref<number | null>(null);
const tax = ref('unspecified');
const reason = ref('');
const busy = ref(false);
const stateLabels: Record<string, string> = { draft: 'Not on sale', live: 'On sale', pending_retirement: 'Delisted (restorable)',
  retirement_executing: 'Retiring', retirement_unknown: 'Retirement needs review', archived: 'Archived', deleted: 'Deleted' };

async function load() {
  const [list, price] = await Promise.all([
    adminGet<{ items: Product[] }>('/v1/admin/catalog/lifecycle'),
    adminGet<{ current: Price | null; history: Price[]; checkout_currency: string }>('/v1/admin/catalog/default-price'),
  ]);
  if (list.ok) products.value = list.data.items; else error.value = describeError(list.code);
  if (price.ok) { current.value = price.data.current; history.value = price.data.history; currency.value = price.data.checkout_currency; }
}

async function saveDefault() {
  if (!amount.value || amount.value <= 0) { message.value = describeError('invalid_default_price'); return; }
  const minor = Math.round(amount.value * 100);
  if (!confirm(`Set the default lifetime price to ${formatAmount(minor, currency.value)}? Existing products keep their current price until provisioned again.`)) return;
  busy.value = true;
  const result = await adminSend('/v1/admin/catalog/default-price', 'POST', { currency: currency.value, unit_amount: minor,
    tax_behavior: tax.value, reason: reason.value, expected_version: current.value?.version ?? 0 });
  busy.value = false;
  message.value = result.ok ? 'Default lifetime price saved.' : describeError(result.code);
  if (result.ok) { amount.value = null; reason.value = ''; }
  await load();
}

async function act(product: Product, action: 'provision' | 'retire' | 'restore') {
  const prompts = { provision: 'Provision this product in Stripe and put it on sale?', retire: 'Delist this product now? It can be restored for 15 days.', restore: 'Restore this product to sale?' };
  if (!confirm(prompts[action])) return;
  const why = prompt('Audit reason');
  if (!why || why.trim().length < 3) return;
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
      <p v-else class="muted">No default price has been set. Lifetime products cannot go on sale until the Owner sets one.</p>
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

    <article class="ui-card section-stack" aria-labelledby="lifecycle-heading">
      <h2 id="lifecycle-heading">Product lifecycle</h2>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!products" role="status">Loading products…</p>
      <div v-else-if="products.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>Product</th><th>App</th><th>Price</th><th>Status</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody><tr v-for="product in products" :key="product.product_id">
            <td>{{ product.name }} <small class="muted">({{ product.kind.replace('_', ' ') }})</small></td>
            <td>{{ product.app_id }}</td>
            <td>{{ product.active_price ? formatAmount(product.active_price.unit_amount, product.active_price.currency) : '—' }}</td>
            <td><span class="status-pill" :class="product.state === 'live' ? 'status-pill--success' : product.state.startsWith('retirement') ? 'status-pill--danger' : 'status-pill--warning'">{{ stateLabels[product.state] ?? product.state }}</span>
              <small v-if="product.state === 'pending_retirement' && product.retire_after" class="muted"> · final {{ formatEpoch(product.retire_after) }}</small></td>
            <td class="row-actions">
              <button v-if="product.state === 'draft' && product.kind === 'lifetime_access'" class="ui-button-secondary" type="button" @click="act(product, 'provision')">Put on sale</button>
              <button v-if="product.state === 'live' && product.kind === 'lifetime_access' && current && product.active_price?.version !== current.version" class="ui-button-ghost" type="button" @click="act(product, 'provision')">Apply new default price</button>
              <button v-if="['draft', 'live'].includes(product.state)" class="ui-button-ghost" type="button" @click="act(product, 'retire')">Delist</button>
              <button v-if="product.state === 'pending_retirement'" class="ui-button-ghost" type="button" @click="act(product, 'restore')">Restore</button>
            </td>
          </tr></tbody></table>
      </div>
      <p v-else class="muted">No products yet. Registering a lifetime App in AuthCenter creates its product here.</p>
      <p v-if="message" role="status">{{ message }}</p>
    </article>
  </section>
</template>
