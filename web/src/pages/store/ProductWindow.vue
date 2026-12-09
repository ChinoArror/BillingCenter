<script setup lang="ts">
// Product details from a store card: a floating window on desktop, full screen on phones. Shows the administrator's
// detail page when it's published, otherwise the card's own text, with the price and the purchase action.
import { computed, ref, watch } from 'vue';
import { Check, ExternalLink, LogIn, ShoppingBag } from '@lucide/vue';
import type { CatalogItem, ImageRatio, ProductDetailResponse } from '../../lib/api-types';
import { buildProductDetailEndpoint, buildProductPath, parseProductDetailResponse } from '../../lib/billing-api';
import { identity, loginPath, signedOut } from '../../lib/session';
import { money } from '../../lib/format';
import UiModal from '../../components/ui/UiModal.vue';
import ProductDetailBody from '../../components/ProductDetailBody.vue';
import { describeGiftPart } from '../../lib/gift-parts';

export type StoreProduct = { key: string; name: string; description: string | null; items: CatalogItem[]; image: string | null; imageRatio: ImageRatio; detail: boolean; productId: string | null };
const props = defineProps<{ product: StoreProduct | null; owned: string | null }>();
const emit = defineEmits<{ close: []; buy: [item: CatalogItem] }>();
const detail = ref<ProductDetailResponse | null>(null);
const loading = ref(false);
const chosen = ref<string | null>(null);
watch(() => props.product, async product => {
  detail.value = null; chosen.value = null;
  if (!product?.detail || !product.productId) return;
  loading.value = true;
  const response = await fetch(buildProductDetailEndpoint(product.productId), { credentials: 'same-origin' }).catch(() => null);
  detail.value = response?.ok ? parseProductDetailResponse(await response.json().catch(() => null)) : null;
  loading.value = false;
});
const offers = computed(() => detail.value?.offers.length ? detail.value.offers : props.product?.items ?? []);
// Custom products: what the purchase adds to the account.
const includes = computed(() => (detail.value?.offers[0] ?? props.product?.items[0])?.includes ?? null);
const offer = computed(() => offers.value.find(item => item.priceCode === chosen.value) ?? offers.value.find(item => item.interval === 'month') ?? offers.value[0] ?? null);
</script>

<template>
  <UiModal :open="!!product" size="product" :title="detail?.title ?? product?.name ?? ''" @close="emit('close')">
    <template v-if="product">
      <span v-if="loading" class="skeleton" style="height:240px" aria-label="Loading details" />
      <ProductDetailBody v-else-if="detail" :title="detail.title" :summary="detail.summary" :body="detail.body" :images="detail.images" :image-ratios="detail.imageRatios" :features="detail.features" :heading-level="2" hide-title />
      <ProductDetailBody v-else :title="product.name" :summary="product.description" :images="product.image ? [product.image] : []" :image-ratios="[product.imageRatio]" :features="[]" :heading-level="2" hide-title />
      <section v-if="includes?.length" class="subtle-box stack-sm" aria-label="What this pack includes">
        <strong>What you get</strong>
        <ul class="feature-list"><li v-for="(part, index) in includes" :key="index"><Check :size="16" aria-hidden="true" />{{ describeGiftPart(part) }}</li></ul>
        <span class="subtle-text">Added to your account once Stripe confirms the payment. A full refund withdraws what is still unused.</span>
      </section>
      <a v-if="detail && product.productId" class="subtle-text" :href="buildProductPath(product.productId)">Open as a page <ExternalLink :size="12" aria-hidden="true" style="display:inline" /></a>
    </template>
    <template #footer>
      <template v-if="offer">
        <div v-if="offers.length > 1" class="segmented" role="group" aria-label="Choose a billing period">
          <button v-for="item in offers" :key="item.id" type="button" :aria-pressed="offer.priceCode === item.priceCode" @click="chosen = item.priceCode">{{ item.interval === 'year' ? 'Yearly' : item.interval === 'month' ? 'Monthly' : 'One-time' }}</button>
        </div>
        <span class="price" style="margin-right:auto"><strong>{{ money(offer.unitAmount, offer.currency) }}</strong><small>{{ offer.interval ? 'per ' + offer.interval : 'one-time' }}</small></span>
        <span v-if="owned" class="badge" data-tone="success">{{ owned }}</span>
        <a v-else-if="signedOut" class="btn btn-primary" :href="loginPath()"><LogIn :size="16" aria-hidden="true" />Sign in to buy</a>
        <span v-else-if="identity?.principal_kind === 'admin'" class="subtle-text">Administrators can’t purchase</span>
        <button v-else-if="offer.priceCode" type="button" class="btn btn-primary" @click="emit('buy', offer)"><ShoppingBag :size="16" aria-hidden="true" />{{ offer.interval ? 'Subscribe' : 'Buy' }}</button>
      </template>
      <span v-else class="muted">Not on sale right now</span>
    </template>
  </UiModal>
</template>
