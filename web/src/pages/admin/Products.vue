<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ExternalLink, ImagePlus, Package } from '@lucide/vue';
import type { AdminCatalogProduct, CatalogPresentation } from '../../lib/api-types';
import { BILLING_ENDPOINTS, CATALOG_LIMITS, buildProductPath, normalizePresentationForSave, parseAdminCatalogProductsResponse, saveAdminCatalogProduct, uploadCatalogMedia } from '../../lib/billing-api';
import { useResource } from '../../lib/resource';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiField from '../../components/ui/UiField.vue';

// How products look in the store. Prices and sale state are managed under Prices and Subscription plans.
const list = useResource<{ items: AdminCatalogProduct[] }>(() => BILLING_ENDPOINTS.adminCatalogProducts, { transform: body => parseAdminCatalogProductsResponse(body) ?? { items: [] } });
const editing = ref<AdminCatalogProduct | null>(null);
const draft = ref<CatalogPresentation | null>(null);
const features = ref('');
const tab = ref<'card' | 'detail'>('card');
const busy = ref(false);
const error = ref('');
const original = ref('');
function open(product: AdminCatalogProduct) {
  editing.value = product; tab.value = 'card'; error.value = '';
  draft.value = normalizePresentationForSave(product.presentation);
  features.value = draft.value.detail.features.join('\n');
  original.value = JSON.stringify([draft.value, features.value]);
}
const dirty = computed(() => !!editing.value && JSON.stringify([draft.value, features.value]) !== original.value);
async function upload(event: Event, place: 'listing' | 'gallery') {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !draft.value) return;
  busy.value = true;
  const result = await uploadCatalogMedia(file);
  busy.value = false; input.value = '';
  if (result.kind !== 'ready') { toast(result.message, 'error'); return; }
  if (place === 'listing') draft.value.listing.image_url = result.url; else draft.value.detail.images = [...draft.value.detail.images, result.url];
  toast('Image uploaded. Save to publish it.');
}
async function save() {
  if (!editing.value || !draft.value || busy.value) return;
  busy.value = true; error.value = '';
  const input = { ...draft.value, detail: { ...draft.value.detail, features: features.value.split('\n').map(item => item.trim()).filter(Boolean) } };
  const result = await saveAdminCatalogProduct(editing.value.product_id, input);
  busy.value = false;
  if (result.kind !== 'ready') { error.value = result.message; return; }
  toast('Store presentation saved.');
  editing.value = null;
  await list.load();
}
onMounted(list.load);
</script>

<template>
  <PageHeader title="Products" description="How each product appears in the store: card text, images and the optional detail page. Prices and availability are set under Prices and Subscription plans.">
    <a class="btn btn-secondary btn-sm" href="/store">Open the store <ExternalLink :size="13" aria-hidden="true" /></a>
  </PageHeader>
  <StateView :state="list.state.value" :error="list.error.value" :has-data="!!list.data.value" label="products" @retry="list.load">
    <EmptyState v-if="!list.data.value?.items.length" :icon="Package" title="No products to present yet" description="Products are created when lifetime Apps are registered or subscription plans are added. Then you can describe them here." />
    <div v-else class="table-wrap"><table class="table">
      <thead><tr><th>Product</th><th>Status</th><th>Store card</th><th>Detail page</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody><tr v-for="product in list.data.value.items" :key="product.product_id">
        <td><div class="cell-main"><span>{{ product.presentation.listing.title || product.name }}</span><span class="mono">{{ product.product_id }}</span></div></td>
        <td><StatusBadge :status="product.state" /></td>
        <td>{{ product.presentation.listing.visible ? 'Shown' : 'Hidden' }}</td>
        <td>{{ product.presentation.detail.visible ? 'Published' : 'Not published' }}</td>
        <td class="actions"><span class="row" style="justify-content:flex-end;flex-wrap:nowrap"><a v-if="product.presentation.detail.visible" class="btn btn-ghost btn-sm" :href="buildProductPath(product.product_id)">View</a><button type="button" class="btn btn-secondary btn-sm" @click="open(product)">Edit presentation</button></span></td>
      </tr></tbody></table></div>
  </StateView>

  <UiDrawer :open="!!editing" size="lg" :title="'Presentation · ' + (editing?.name ?? '')" description="Changes are visible in the store as soon as you save." :dirty="dirty" :busy="busy" @close="editing = null">
    <template #steps><nav class="tabs" role="tablist" style="padding:0 24px" aria-label="Presentation sections">
      <button type="button" class="tab" role="tab" :aria-selected="tab === 'card'" @click="tab = 'card'">Store card</button>
      <button type="button" class="tab" role="tab" :aria-selected="tab === 'detail'" @click="tab = 'detail'">Detail page</button></nav></template>
    <template v-if="draft">
      <p v-if="error" class="callout" data-tone="danger" role="alert">{{ error }}</p>
      <template v-if="tab === 'card'">
        <label class="switch-row" style="padding-top:0"><span class="switch-row-copy"><strong>Show in the store</strong><span>When off, the product isn’t listed even if it’s on sale.</span></span><input v-model="draft.listing.visible" type="checkbox" role="switch" class="switch"></label>
        <UiField label="Title" :hint="`Leave empty to use the product name. ${draft.listing.title.length}/${CATALOG_LIMITS.listingTitle}`" optional v-slot="{ id, describedby }"><input :id="id" v-model="draft.listing.title" class="input" :maxlength="CATALOG_LIMITS.listingTitle" :placeholder="editing?.name" :aria-describedby="describedby"></UiField>
        <UiField label="Summary" :hint="`One or two sentences. ${draft.listing.summary.length}/${CATALOG_LIMITS.listingSummary}`" optional v-slot="{ id, describedby }"><textarea :id="id" v-model="draft.listing.summary" class="textarea" rows="3" :maxlength="CATALOG_LIMITS.listingSummary" :aria-describedby="describedby" /></UiField>
        <div class="form-grid">
          <UiField label="Badge" hint="Short label such as “New”. Leave empty for none." optional v-slot="{ id }"><input :id="id" v-model="draft.listing.badge" class="input" :maxlength="CATALOG_LIMITS.listingBadge"></UiField>
          <UiField label="Sort position" hint="Lower numbers appear first." optional v-slot="{ id }"><input :id="id" v-model.number="draft.listing.position" class="input" type="number" :min="CATALOG_LIMITS.listingPositionMin" :max="CATALOG_LIMITS.listingPositionMax"></UiField>
        </div>
        <UiField label="Card image" hint="PNG, JPEG, WebP or GIF up to 3 MB. Shown at 16:9." optional v-slot="{ id }">
          <div class="row"><label class="btn btn-secondary btn-sm" :for="id"><ImagePlus :size="14" aria-hidden="true" />{{ draft.listing.image_url ? 'Replace image' : 'Upload image' }}</label>
            <input :id="id" type="file" class="sr-only" accept="image/png,image/jpeg,image/webp,image/gif" @change="upload($event, 'listing')">
            <button v-if="draft.listing.image_url" type="button" class="btn btn-ghost btn-sm" @click="draft.listing.image_url = ''">Remove</button></div>
        </UiField>
        <section class="stack-sm"><h3 style="font-size:var(--text-md)">Preview</h3>
          <article class="product-card" style="max-width:22rem"><div v-if="draft.listing.image_url" class="product-media"><img :src="draft.listing.image_url" alt=""></div>
            <div class="product-body"><div class="row-between"><strong>{{ draft.listing.title || editing?.name }}</strong><span v-if="draft.listing.badge" class="badge" data-tone="accent">{{ draft.listing.badge }}</span></div><p>{{ draft.listing.summary || 'No summary yet.' }}</p></div></article></section>
      </template>
      <template v-else>
        <label class="switch-row" style="padding-top:0"><span class="switch-row-copy"><strong>Publish a detail page</strong><span>Adds a “Details” page linked from the store card.</span></span><input v-model="draft.detail.visible" type="checkbox" role="switch" class="switch"></label>
        <UiField label="Page title" optional v-slot="{ id }"><input :id="id" v-model="draft.detail.title" class="input" :maxlength="CATALOG_LIMITS.detailTitle"></UiField>
        <UiField label="Summary" optional v-slot="{ id }"><textarea :id="id" v-model="draft.detail.summary" class="textarea" rows="2" :maxlength="CATALOG_LIMITS.detailSummary" /></UiField>
        <UiField label="Description" :hint="'Plain text. Separate paragraphs with an empty line. ' + draft.detail.body.length + '/' + CATALOG_LIMITS.detailBody" optional v-slot="{ id, describedby }"><textarea :id="id" v-model="draft.detail.body" class="textarea" rows="8" :maxlength="CATALOG_LIMITS.detailBody" :aria-describedby="describedby" /></UiField>
        <UiField label="What’s included" :hint="'One feature per line, up to ' + CATALOG_LIMITS.detailFeaturesMax + '.'" optional v-slot="{ id }"><textarea :id="id" v-model="features" class="textarea" rows="4" /></UiField>
        <UiField label="Gallery" :hint="'Up to ' + CATALOG_LIMITS.detailImagesMax + ' images.'" optional v-slot="{ id }">
          <div class="row"><img v-for="(image, index) in draft.detail.images" :key="image" :src="image" alt="" style="width:96px;height:54px;object-fit:cover;border-radius:6px;border:1px solid var(--border)" :title="'Image ' + (index + 1)">
            <label v-if="draft.detail.images.length < CATALOG_LIMITS.detailImagesMax" class="btn btn-secondary btn-sm" :for="id"><ImagePlus :size="14" aria-hidden="true" />Add image</label>
            <input :id="id" type="file" class="sr-only" accept="image/png,image/jpeg,image/webp,image/gif" @change="upload($event, 'gallery')">
            <button v-if="draft.detail.images.length" type="button" class="btn btn-ghost btn-sm" @click="draft.detail.images = draft.detail.images.slice(0, -1)">Remove last</button></div>
        </UiField>
      </template>
    </template>
    <template #footer><button type="button" class="btn btn-secondary" :disabled="busy" @click="editing = null">Cancel</button><button type="button" class="btn btn-primary" :disabled="busy || !dirty" @click="save"><span v-if="busy" class="spinner" aria-hidden="true" />Save presentation</button></template>
  </UiDrawer>
</template>
