<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ArrowLeft, LogIn, PackageX, ShoppingBag } from '@lucide/vue';
import type { CatalogItem, ProductDetailResponse } from '../../lib/api-types';
import { buildProductDetailEndpoint, parseProductDetailResponse } from '../../lib/billing-api';
import { useResource } from '../../lib/resource';
import { hasScope, identity, loginPath, signedOut } from '../../lib/session';
import { money } from '../../lib/format';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import CheckoutDialog from './CheckoutDialog.vue';
import ProductDetailBody from '../../components/ProductDetailBody.vue';

const props = defineProps<{ productId: string }>();
const detail = useResource<ProductDetailResponse>(() => buildProductDetailEndpoint(props.productId), { transform: body => parseProductDetailResponse(body) as ProductDetailResponse });
const chosen = ref<string | null>(null);
const checkout = ref<CatalogItem | null>(null);
const offer = computed(() => detail.data.value?.offers.find(item => item.priceCode === chosen.value) ?? detail.data.value?.offers[0] ?? null);
onMounted(detail.load);
</script>

<template>
  <div class="store-wrap">
    <nav class="crumbs" aria-label="Breadcrumb" style="padding-top:24px"><a href="/store"><ArrowLeft :size="13" aria-hidden="true" style="display:inline;vertical-align:-2px" /> Store</a></nav>
    <StateView v-if="detail.state.value !== 'error'" :state="detail.state.value" :error="detail.error.value" :has-data="!!detail.data.value" label="product" @retry="detail.load">
      <div v-if="detail.data.value" class="product-detail">
        <ProductDetailBody :title="detail.data.value.title" :summary="detail.data.value.summary" :body="detail.data.value.body" :images="detail.data.value.images"
          :image-ratios="detail.data.value.imageRatios" :features="detail.data.value.features" />
        <aside class="buy-box" aria-label="Purchase">
          <template v-if="offer">
            <div v-if="detail.data.value.offers.length > 1" class="segmented" role="group" aria-label="Choose a billing period">
              <button v-for="item in detail.data.value.offers" :key="item.id" type="button" :aria-pressed="offer.priceCode === item.priceCode" @click="chosen = item.priceCode">{{ item.interval === 'year' ? 'Yearly' : item.interval === 'month' ? 'Monthly' : 'One-time' }}</button>
            </div>
            <span class="price"><strong>{{ money(offer.unitAmount, offer.currency) }}</strong><small>{{ offer.interval ? 'per ' + offer.interval + ', cancel any time' : 'one-time payment, lifetime access' }}</small></span>
            <a v-if="signedOut" class="btn btn-primary btn-lg" :href="loginPath()"><LogIn :size="17" aria-hidden="true" />Sign in to buy</a>
            <p v-else-if="identity?.principal_kind === 'admin'" class="subtle-text">Administrator accounts can’t purchase. <a v-if="hasScope('catalog:write')" href="/dash/products">Edit this product</a></p>
            <button v-else type="button" class="btn btn-primary btn-lg" :disabled="!offer.priceCode" @click="checkout = offer"><ShoppingBag :size="17" aria-hidden="true" />{{ offer.interval ? 'Subscribe' : 'Buy' }}</button>
            <p class="subtle-text">Payment by Stripe. Order status appears in your Billing transactions.</p>
          </template>
          <p v-else class="muted">This product isn’t on sale right now.</p>
        </aside>
      </div>
    </StateView>
    <EmptyState v-else :icon="PackageX" title="This product isn’t available" description="It may no longer be on sale, or its detail page isn’t published."><a class="btn btn-secondary" href="/store">Back to the store</a></EmptyState>
  </div>
  <CheckoutDialog :item="checkout" :product-name="detail.data.value?.title ?? ''" @close="checkout = null" />
</template>
