<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ArrowLeft, ImagePlus, Save } from '@lucide/vue';
import type { AdminCatalogProductsResponse, CatalogPresentation, ResourceState } from '../lib/api-types';
import { BILLING_ENDPOINTS, buildProductPath, fetchResource, parseAdminCatalogProductsResponse,
  normalizePresentationForSave, saveAdminCatalogProduct, uploadCatalogMedia } from '../lib/billing-api';
import StateCard from './StateCard.vue';

defineProps<{ loginUrl: string }>();
const state = ref<ResourceState<AdminCatalogProductsResponse>>({ kind: 'loading' });
const selection = ref(new URLSearchParams(location.search).get('product') || '');
const draft = ref<CatalogPresentation | null>(null);
const gallery = ref('');
const highlights = ref('');
const busy = ref(false);
const message = ref('');
const hasError = ref(false);
const products = computed(() => state.value.kind === 'ready' ? state.value.data.items : []);

function selectProduct() {
  const product = products.value.find(item => item.product_id === selection.value);
  draft.value = product ? normalizePresentationForSave(product.presentation) : null;
  gallery.value = draft.value?.detail.images.join('\n') ?? '';
  highlights.value = draft.value?.detail.features.join('\n') ?? '';
  message.value = '';
  hasError.value = false;
}

async function load() {
  state.value = { kind: 'loading' };
  state.value = await fetchResource(BILLING_ENDPOINTS.adminCatalogProducts, parseAdminCatalogProductsResponse);
  if (!products.value.some(item => item.product_id === selection.value)) selection.value = products.value[0]?.product_id ?? '';
  selectProduct();
}

async function save() {
  if (!draft.value || busy.value) return;
  busy.value = true;
  message.value = '';
  try {
    const input = normalizePresentationForSave(draft.value);
    input.detail.images = gallery.value.split('\n').map(line => line.trim()).filter(Boolean);
    input.detail.features = highlights.value.split('\n').map(line => line.trim()).filter(Boolean);
    const result = await saveAdminCatalogProduct(selection.value, input);
    hasError.value = result.kind !== 'ready';
    if (result.kind === 'ready') {
      const product = products.value.find(item => item.product_id === selection.value);
      if (product) product.presentation = result.data;
      selectProduct();
      message.value = 'Display settings saved.';
    } else {
      message.value = result.message;
    }
  } finally { busy.value = false; }
}

async function upload(event: Event, place: 'listing' | 'gallery') {
  const field = event.target as HTMLInputElement;
  const file = field.files?.[0];
  if (!file || !draft.value || busy.value) return;
  busy.value = true;
  message.value = '';
  try {
    const result = await uploadCatalogMedia(file);
    hasError.value = result.kind !== 'ready';
    if (result.kind === 'ready') {
      if (place === 'listing') draft.value.listing.image_url = result.url;
      else gallery.value = [gallery.value.trim(), result.url].filter(Boolean).join('\n');
      message.value = 'Image uploaded. Save to apply it to the product.';
    } else message.value = result.message;
  } finally { busy.value = false; field.value = ''; }
}

onMounted(load);
</script>

<template>
  <div v-if="state.kind === 'ready' && products.length" class="section-stack catalog-editor">
    <div class="catalog-editor-selection">
      <label>Product
        <select v-model="selection" :disabled="busy" @change="selectProduct">
          <option v-for="product in products" :key="product.product_id" :value="product.product_id">{{ product.name }} · {{ product.state }}</option>
        </select>
      </label>
      <a class="ui-button-secondary" :href="buildProductPath(selection)">Open product page</a>
    </div>
    <form v-if="draft" aria-label="Product display settings" @submit.prevent="save">
      <div class="catalog-editor-grid">
        <fieldset :disabled="busy">
          <legend>Catalog card</legend>
          <label class="catalog-check"><input v-model="draft.listing.visible" type="checkbox" role="switch"> Show in catalog</label>
          <label>Title<input v-model="draft.listing.title" maxlength="120"></label>
          <label>Summary<textarea v-model="draft.listing.summary" rows="3" maxlength="320"></textarea></label>
          <label>Badge<input v-model="draft.listing.badge" maxlength="40"></label>
          <label>Sort position<input v-model.number="draft.listing.position" type="number" min="-100000" max="100000" step="1" required></label>
          <label>Card image path<input v-model="draft.listing.image_url" placeholder="/catalog-media/…" maxlength="160"></label>
          <label class="catalog-file"><ImagePlus :size="16" aria-hidden="true" /> Upload card image
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" @change="upload($event, 'listing')">
          </label>
        </fieldset>
        <fieldset :disabled="busy">
          <legend>Product detail</legend>
          <label class="catalog-check"><input v-model="draft.detail.visible" type="checkbox" role="switch"> Open detail page</label>
          <label>Title<input v-model="draft.detail.title" maxlength="160"></label>
          <label>Summary<textarea v-model="draft.detail.summary" rows="3" maxlength="640"></textarea></label>
          <label>Description<textarea v-model="draft.detail.body" rows="6" maxlength="12000"></textarea></label>
          <label>Highlights, one per line<textarea v-model="highlights" rows="3"></textarea></label>
          <label>Gallery image paths, one per line<textarea v-model="gallery" rows="3" placeholder="/catalog-media/…"></textarea></label>
          <label class="catalog-file"><ImagePlus :size="16" aria-hidden="true" /> Add gallery image
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" @change="upload($event, 'gallery')">
          </label>
        </fieldset>
      </div>
      <p v-if="message" :role="hasError ? 'alert' : 'status'">{{ message }}</p>
      <div class="catalog-save">
        <button class="ui-button-primary" type="submit" :disabled="busy"><Save :size="16" aria-hidden="true" /> Save display settings</button>
        <button class="ui-button-secondary" type="button" :disabled="busy" @click="load">Reload saved settings</button>
      </div>
    </form>
  </div>
  <p v-else-if="state.kind === 'ready'" role="status">No products are available to configure.</p>
  <StateCard v-else :state="state" :endpoint="BILLING_ENDPOINTS.adminCatalogProducts" title="Display settings" :login-url="loginUrl" @retry="load" />
  <a class="ui-button-ghost" href="/#billing"><ArrowLeft :size="16" aria-hidden="true" /> Back to catalog</a>
</template>

<style scoped>
.catalog-editor-selection,.catalog-save{display:flex;align-items:end;flex-wrap:wrap;gap:12px}
.catalog-editor-selection label{min-width:min(100%,16rem)}
.catalog-editor-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr));gap:16px}
fieldset{min-width:0;padding:16px;border:1px solid var(--border);border-radius:12px;display:grid;align-content:start;gap:12px;margin:0}
legend{font-weight:650;padding:0 5px}
label{display:grid;gap:5px;font-size:.875rem;font-weight:550}
input:not([type=checkbox]),select,textarea{width:100%;min-width:0;padding:8px 10px;min-height:42px;background:var(--bg);color:var(--text-primary);border:1px solid var(--border);border-radius:8px;font:inherit}
textarea{resize:vertical}
.catalog-check{display:flex;align-items:center;gap:10px;min-height:40px}
.catalog-file{grid-template-columns:auto 1fr;align-items:center}
.catalog-file input{grid-column:1/-1}
.catalog-save{margin-top:16px}
</style>
