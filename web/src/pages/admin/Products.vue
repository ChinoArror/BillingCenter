<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ExternalLink, Gift, ImagePlus, Package, Plus } from '@lucide/vue';
import { IMAGE_RATIOS, type AdminCatalogProduct, type CatalogPresentation, type ImageRatio } from '../../lib/api-types';
import { BILLING_ENDPOINTS, CATALOG_LIMITS, buildProductPath, normalizePresentationForSave, parseAdminCatalogProductsResponse, saveAdminCatalogProduct, uploadCatalogMedia } from '../../lib/billing-api';
import { useResource } from '../../lib/resource';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiField from '../../components/ui/UiField.vue';
import UiSelect from '../../components/ui/UiSelect.vue';
import ProductDetailBody from '../../components/ProductDetailBody.vue';
import UiModal from '../../components/ui/UiModal.vue';
import TopupSettingsPanel from '../../components/TopupSettingsPanel.vue';
import { adminGet, adminSend, describeError } from '../../lib/admin-api';
import { askReason } from '../../lib/confirm';
import { hasScope } from '../../lib/session';
import { count, money } from '../../lib/format';
import { describeGiftPart, type GiftPart } from '../../lib/gift-parts';

// Custom products sell a saved gift (for example a storage pack) instead of App access.
type CustomProduct = { product_id: string; name: string; state: string; sale_enabled: number; gift_template_id: string; template_name: string | null; template_version: number | null;
  tax_behavior: string; pending_amount: number | null; unit_amount: number | null; currency: string | null; sold: number };
type SavedGift = { template_id: string; name: string; current_version: number; state: string; components: GiftPart[] };
const custom = useResource<{ items: CustomProduct[] }>(() => '/v1/admin/custom-products');
const savedGifts = ref<SavedGift[]>([]);
const canEditCatalog = computed(() => hasScope('catalog:write'));
const taxOptions = [{ value: 'unspecified', label: 'Use the Stripe account default' }, { value: 'inclusive', label: 'Tax included in the price' }, { value: 'exclusive', label: 'Tax added at checkout' }];
const giftOptions = computed(() => savedGifts.value.filter(item => item.state === 'active').map(item => ({ value: item.template_id, label: item.name, hint: item.components.map(part => describeGiftPart(part)).join(' · ') })));
const customForm = ref<{ editing: CustomProduct | null; name: string; templateId: string; amount: string; tax: string; reason: string; error: string } | null>(null);
const customBusy = ref(false);
function openCustom(item: CustomProduct | null = null) {
  customForm.value = { editing: item, name: item?.name ?? '', templateId: item?.gift_template_id ?? '', amount: item?.unit_amount ? String(item.unit_amount / 100) : '',
    tax: item?.tax_behavior ?? 'unspecified', reason: '', error: '' };
}
async function saveCustom() {
  const f = customForm.value;
  if (!f) return;
  const minor = Math.round(Number(f.amount) * 100);
  if (!f.editing && !f.name.trim()) { f.error = 'Give the product a name.'; return; }
  if (!f.templateId) { f.error = 'Choose the saved gift it sells.'; return; }
  if (!Number.isFinite(minor) || minor < 100) { f.error = 'Enter a price of at least HK$1.'; return; }
  if (f.reason.trim().length < 3) { f.error = 'Enter an audit reason of at least 3 characters.'; return; }
  customBusy.value = true; f.error = '';
  let result;
  if (!f.editing) {
    result = await adminSend<{ product_id: string; state?: string; error?: string }>('/v1/admin/custom-products', 'POST', { name: f.name.trim(), template_id: f.templateId, amount: minor, tax_behavior: f.tax, reason: f.reason.trim() });
  } else {
    result = { ok: true } as Awaited<ReturnType<typeof adminSend>>;
    if (f.templateId !== f.editing.gift_template_id) result = await adminSend(`/v1/admin/custom-products/${f.editing.product_id}/gift`, 'POST', { template_id: f.templateId, reason: f.reason.trim() });
    if (result.ok && (minor !== f.editing.unit_amount || f.tax !== f.editing.tax_behavior || f.editing.pending_amount)) {
      result = await adminSend(`/v1/admin/custom-products/${f.editing.product_id}/price`, 'POST', { amount: minor, tax_behavior: f.tax, reason: f.reason.trim() });
    }
  }
  customBusy.value = false;
  if (!result.ok) { f.error = describeError(result.code); return; }
  const pending = (result.data as { error?: string } | undefined)?.error;
  toast(pending ? 'Saved. Stripe hasn’t confirmed the price yet; open it again later and save to retry.' : f.editing ? 'Custom product updated.' : 'Custom product created and on sale.', pending ? 'info' : 'success');
  customForm.value = null;
  await Promise.all([custom.load(), list.load()]);
}
async function toggleSale(item: CustomProduct) {
  const on = !item.sale_enabled;
  const reason = await askReason(on ? 'It appears in the store again and can be bought.' : 'It disappears from the store. People who bought it keep what it gave them.',
    { title: on ? `Put “${item.name}” on sale?` : `Take “${item.name}” off sale?`, confirmLabel: on ? 'Put on sale' : 'Take off sale', suggestion: on ? 'Pack available again' : 'Pack paused' });
  if (!reason) return;
  const result = await adminSend(`/v1/admin/custom-products/${item.product_id}/sale`, 'POST', { enabled: on, reason });
  if (!result.ok) { toast(describeError(result.code), 'error'); return; }
  toast(on ? 'On sale.' : 'Taken off sale.');
  await custom.load();
}

// How products look in the store. Prices and sale state are managed under Prices and Subscription plans.
const list = useResource<{ items: AdminCatalogProduct[] }>(() => BILLING_ENDPOINTS.adminCatalogProducts, { transform: body => parseAdminCatalogProductsResponse(body) ?? { items: [] } });
const editing = ref<AdminCatalogProduct | null>(null);
const draft = ref<CatalogPresentation | null>(null);
const features = ref('');
const tab = ref<'card' | 'detail'>('card');
const previewAs = ref<'desktop' | 'mobile'>('desktop');
const previewFeatures = computed(() => features.value.split('\n').map(f => f.trim()).filter(Boolean));
const ratioOptions = IMAGE_RATIOS.map(value => ({ value, label: { '1:1': 'Square (1:1)', '4:3': 'Standard (4:3)', '3:2': 'Photo (3:2)', '16:9': 'Wide (16:9)', '21:9': 'Banner (21:9)', '9:16': 'Portrait (9:16)' }[value] }));
const ratioCss = (ratio: ImageRatio) => ratio.replace(':', ' / ');
function removeImage(index: number) {
  if (!draft.value) return;
  draft.value.detail.images = draft.value.detail.images.filter((_, i) => i !== index);
  draft.value.detail.image_ratios = draft.value.detail.image_ratios.filter((_, i) => i !== index);
}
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
  if (place === 'listing') draft.value.listing.image_url = result.url;
  else { draft.value.detail.images = [...draft.value.detail.images, result.url]; draft.value.detail.image_ratios = [...draft.value.detail.image_ratios, '16:9']; }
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
onMounted(async () => {
  await Promise.all([list.load(), custom.load()]);
  const gifts = await adminGet<{ items: SavedGift[] }>('/v1/admin/gift-templates');
  if (gifts.ok) savedGifts.value = gifts.data.items;
});
</script>

<template>
  <PageHeader title="Products" description="How each product appears in the store: card text, images and the optional detail page. Prices and availability are set under Prices and Subscription plans.">
    <a class="btn btn-secondary btn-sm" href="/store">Open the store <ExternalLink :size="13" aria-hidden="true" /></a>
  </PageHeader>
  <TopupSettingsPanel />
  <section class="panel" aria-label="Custom products" style="margin-bottom:24px">
    <div class="panel-head"><div><h2>Custom products</h2><p>Sell a saved gift on its own, for example a storage pack or a credit bundle. Payment gives the gift; a full refund withdraws what is still unused. <a href="/user/docs/en/admin.html#custom-products">Learn more</a></p></div>
      <button v-if="canEditCatalog" type="button" class="btn btn-primary btn-sm" @click="openCustom()"><Plus :size="14" aria-hidden="true" />New custom product</button></div>
    <StateView :state="custom.state.value" :error="custom.error.value" :has-data="!!custom.data.value" label="custom products" @retry="custom.load">
      <EmptyState v-if="!custom.data.value?.items.length" :icon="Gift" title="No custom products yet" description="Create a saved gift under Gifts first (what the product gives), then sell it here at a price you set." />
      <div v-else class="table-wrap"><table class="table">
        <thead><tr><th>Product</th><th>Gives</th><th>Price</th><th>Sold</th><th>Status</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="item in custom.data.value.items" :key="item.product_id">
          <td><div class="cell-main"><strong>{{ item.name }}</strong><span class="mono subtle-text">{{ item.product_id }}</span></div></td>
          <td>{{ item.template_name ?? '—' }} <span class="subtle-text">v{{ item.template_version }}</span></td>
          <td class="tabular">{{ item.unit_amount ? money(item.unit_amount, item.currency) : '—' }}<span v-if="item.pending_amount" class="subtle-text" style="display:block">{{ money(item.pending_amount, 'hkd') }} waiting for Stripe</span></td>
          <td class="tabular">{{ count(item.sold) }}</td>
          <td><StatusBadge :status="item.state !== 'live' ? 'pending' : item.sale_enabled ? 'active' : 'paused'" :label="item.state !== 'live' ? 'Setting up' : item.sale_enabled ? 'On sale' : 'Off sale'" /></td>
          <td class="actions"><span v-if="canEditCatalog" class="row" style="justify-content:flex-end;flex-wrap:nowrap">
            <button type="button" class="btn btn-secondary btn-sm" :aria-label="'Edit ' + item.name" @click="openCustom(item)">Edit</button>
            <button v-if="item.state === 'live'" type="button" class="btn btn-ghost btn-sm" :aria-label="(item.sale_enabled ? 'Take off sale ' : 'Put on sale ') + item.name" @click="toggleSale(item)">{{ item.sale_enabled ? 'Take off sale' : 'Put on sale' }}</button>
          </span></td>
        </tr></tbody></table></div>
    </StateView>
  </section>

  <UiModal :open="!!customForm" :title="customForm?.editing ? 'Edit ' + customForm.editing.name : 'New custom product'" description="The price is in HKD and is set up on Stripe when you save. Write its store description afterwards with Edit presentation below." @close="!customBusy && (customForm = null)">
    <template v-if="customForm">
      <UiField v-if="!customForm.editing" label="Name" hint="Shown in the store, for example “50 GB storage pack”." required v-slot="{ id }"><input :id="id" v-model="customForm.name" class="input" maxlength="80"></UiField>
      <UiField label="Gives" hint="A saved gift from Gifts › Saved gifts. Each purchase gives its current version." required v-slot="{ id }"><UiSelect :id="id" v-model="customForm.templateId" :options="giftOptions" placeholder="Choose a saved gift" label="Gives" /></UiField>
      <div class="form-grid">
        <UiField label="Price (HKD)" hint="Enter only an approved price." required v-slot="{ id }"><input :id="id" v-model="customForm.amount" class="input" inputmode="decimal" placeholder="For example 38"></UiField>
        <UiField label="Tax" required v-slot="{ id }"><UiSelect :id="id" v-model="customForm.tax" :options="taxOptions" label="Tax" /></UiField>
      </div>
      <UiField label="Audit reason" required :error="customForm.error" v-slot="{ id, describedby, invalid }"><textarea :id="id" v-model="customForm.reason" data-suggest="Approved custom product" class="textarea" rows="2" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid" /></UiField>
    </template>
    <template #footer>
      <button type="button" class="btn btn-secondary" :disabled="customBusy" @click="customForm = null">Cancel</button>
      <button type="button" class="btn btn-primary" :disabled="customBusy" @click="saveCustom"><span v-if="customBusy" class="spinner" aria-hidden="true" />{{ customForm?.editing ? 'Save' : 'Create and put on sale' }}</button>
    </template>
  </UiModal>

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
        <UiField label="Card image" hint="PNG, JPEG, WebP or GIF up to 3 MB. Choose the shape it is shown in below." optional v-slot="{ id }">
          <div class="row"><label class="btn btn-secondary btn-sm" :for="id"><ImagePlus :size="14" aria-hidden="true" />{{ draft.listing.image_url ? 'Replace image' : 'Upload image' }}</label>
            <input :id="id" type="file" class="sr-only" accept="image/png,image/jpeg,image/webp,image/gif" @change="upload($event, 'listing')">
            <button v-if="draft.listing.image_url" type="button" class="btn btn-ghost btn-sm" @click="draft.listing.image_url = ''">Remove</button></div>
        </UiField>
        <UiField v-if="draft.listing.image_url" label="Card image shape" hint="The image is cropped to this aspect ratio on the store card." v-slot="{ id }"><UiSelect :id="id" v-model="draft.listing.image_ratio" :options="ratioOptions" label="Card image shape" /></UiField>
        <section class="stack-sm"><h3 style="font-size:var(--text-md)">Preview</h3>
          <article class="product-card" style="max-width:22rem"><div v-if="draft.listing.image_url" class="product-media" :style="{ '--card-ratio': ratioCss(draft.listing.image_ratio) }"><img :src="draft.listing.image_url" alt=""></div>
            <div class="product-body"><div class="row-between"><strong>{{ draft.listing.title || editing?.name }}</strong><span v-if="draft.listing.badge" class="badge" data-tone="accent">{{ draft.listing.badge }}</span></div><p>{{ draft.listing.summary || 'No summary yet.' }}</p></div></article></section>
      </template>
      <template v-else>
        <label class="switch-row" style="padding-top:0"><span class="switch-row-copy"><strong>Publish a detail page</strong><span>Adds a “Details” page linked from the store card.</span></span><input v-model="draft.detail.visible" type="checkbox" role="switch" class="switch"></label>
        <UiField label="Page title" optional v-slot="{ id }"><input :id="id" v-model="draft.detail.title" class="input" :maxlength="CATALOG_LIMITS.detailTitle"></UiField>
        <UiField label="Summary" optional v-slot="{ id }"><textarea :id="id" v-model="draft.detail.summary" class="textarea" rows="2" :maxlength="CATALOG_LIMITS.detailSummary" /></UiField>
        <UiField label="Description" :hint="'Formatting: ## Heading · ### Smaller heading · - list item · 1. numbered item · **bold** · *italic* · [link](https://…) · empty line = new paragraph. ' + draft.detail.body.length + '/' + CATALOG_LIMITS.detailBody" optional v-slot="{ id, describedby }"><textarea :id="id" v-model="draft.detail.body" class="textarea" rows="8" :maxlength="CATALOG_LIMITS.detailBody" :aria-describedby="describedby" /></UiField>
        <UiField label="What’s included" :hint="'One feature per line, up to ' + CATALOG_LIMITS.detailFeaturesMax + '.'" optional v-slot="{ id }"><textarea :id="id" v-model="features" class="textarea" rows="4" /></UiField>
        <UiField label="Gallery" :hint="'Up to ' + CATALOG_LIMITS.detailImagesMax + ' images. Choose a shape for each.'" optional v-slot="{ id }">
          <div class="stack-sm">
            <div v-for="(image, index) in draft.detail.images" :key="image" class="row gallery-row">
              <img :src="image" alt="" class="gallery-thumb" :style="{ aspectRatio: ratioCss(draft.detail.image_ratios[index] ?? '16:9') }">
              <UiSelect :model-value="draft.detail.image_ratios[index] ?? '16:9'" :options="ratioOptions" :label="'Shape of image ' + (index + 1)" style="width:12rem" @update:model-value="value => { draft!.detail.image_ratios[index] = value as ImageRatio; }" />
              <button type="button" class="btn btn-ghost btn-sm" :aria-label="'Remove image ' + (index + 1)" @click="removeImage(index)">Remove</button>
            </div>
            <div><label v-if="draft.detail.images.length < CATALOG_LIMITS.detailImagesMax" class="btn btn-secondary btn-sm" :for="id"><ImagePlus :size="14" aria-hidden="true" />Add image</label>
              <input :id="id" type="file" class="sr-only" accept="image/png,image/jpeg,image/webp,image/gif" @change="upload($event, 'gallery')"></div>
          </div>
        </UiField>
        <section class="stack-sm" aria-label="Detail preview">
          <div class="row-between"><h3 style="font-size:var(--text-md)">Preview</h3>
            <div class="segmented" role="group" aria-label="Preview size"><button type="button" :aria-pressed="previewAs === 'desktop'" @click="previewAs = 'desktop'">Desktop window</button><button type="button" :aria-pressed="previewAs === 'mobile'" @click="previewAs = 'mobile'">Phone</button></div></div>
          <div class="detail-preview" :data-size="previewAs">
            <ProductDetailBody :title="draft.detail.title || editing?.name || ''" :summary="draft.detail.summary" :body="draft.detail.body" :images="draft.detail.images"
              :image-ratios="draft.detail.image_ratios" :features="previewFeatures" :heading-level="2" />
          </div>
        </section>
      </template>
    </template>
    <template #footer><button type="button" class="btn btn-secondary" :disabled="busy" @click="editing = null">Cancel</button><button type="button" class="btn btn-primary" :disabled="busy || !dirty" @click="save"><span v-if="busy" class="spinner" aria-hidden="true" />Save presentation</button></template>
  </UiDrawer>
</template>
