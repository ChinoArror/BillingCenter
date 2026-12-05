<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  ArrowLeft,
  Check,
  LogIn,
  Package,
  ShoppingBag,
  SlidersHorizontal,
} from '@lucide/vue';
import type {
  CatalogItem,
  ProductDetailResponse,
  ResourceState,
  SessionResponse,
} from '../lib/api-types';
import {
  ADMIN_CATALOG_PATH,
  buildProductDetailEndpoint,
  formatMoney,
  splitPlainTextParagraphs,
} from '../lib/billing-api';
import StateCard from './StateCard.vue';

const props = defineProps<{
  productId: string;
  state: ResourceState<ProductDetailResponse>;
  sessionState: ResourceState<SessionResponse>;
  retrying: boolean;
  loginUrl: string;
  isCatalogAdmin: boolean;
}>();

const emit = defineEmits<{
  backToCatalog: [];
  retry: [];
  startCheckout: [item: CatalogItem];
  openAdmin: [productId: string];
}>();

const activeImageIndex = ref(0);
const selectedOfferId = ref<string | null>(null);

const endpoint = computed(() => buildProductDetailEndpoint(props.productId));

const isClearlySignedOut = computed(
  () =>
    props.sessionState.kind === 'unauthenticated' ||
    (props.sessionState.kind === 'ready' && !props.sessionState.data.authenticated),
);

const detailData = computed(() => (props.state.kind === 'ready' ? props.state.data : null));

const paragraphs = computed(() => splitPlainTextParagraphs(detailData.value?.body));

const activeImageUrl = computed(() => {
  const images = detailData.value?.images ?? [];
  if (images.length === 0) return null;
  return images[activeImageIndex.value] ?? images[0] ?? null;
});

const selectedOffer = computed<CatalogItem | null>(() => {
  const offers = detailData.value?.offers ?? [];
  if (offers.length === 0) return null;
  if (selectedOfferId.value) {
    const match = offers.find((offer) => offer.id === selectedOfferId.value);
    if (match) return match;
  }
  return offers.find((offer) => Boolean(offer.priceCode)) ?? offers[0] ?? null;
});

watch(
  () => [props.productId, detailData.value] as const,
  ([, data]) => {
    activeImageIndex.value = 0;
    if (!data || data.offers.length === 0) {
      selectedOfferId.value = null;
      return;
    }
    const existing = data.offers.find((offer) => offer.id === selectedOfferId.value);
    if (!existing) {
      const firstPurchasable = data.offers.find((offer) => Boolean(offer.priceCode)) ?? data.offers[0];
      selectedOfferId.value = firstPurchasable?.id ?? null;
    }
  },
  { immediate: true },
);

function handleThumbKeydown(event: KeyboardEvent, index: number) {
  const count = detailData.value?.images.length ?? 0;
  if (count <= 1) return;
  let nextIndex = index;
  if (event.key === 'ArrowRight') nextIndex = (index + 1) % count;
  else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + count) % count;
  else if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = count - 1;
  else return;

  event.preventDefault();
  activeImageIndex.value = nextIndex;
  const list = (event.currentTarget as HTMLElement)?.parentElement;
  const nextBtn = list?.querySelectorAll<HTMLButtonElement>('button[data-thumb]')[nextIndex];
  nextBtn?.focus();
}

function formatOfferPrice(offer: CatalogItem): string {
  const formatted = formatMoney(offer.unitAmount, offer.currency);
  if (!formatted) return 'Pricing published at checkout';
  return offer.interval ? `${formatted} / ${offer.interval}` : formatted;
}
</script>

<template>
  <div class="section-stack">
    <div class="product-topbar">
      <a
        class="ui-button-ghost product-back-link"
        href="/#billing"
        @click.prevent="emit('backToCatalog')"
      >
        <ArrowLeft :size="16" :stroke-width="1.75" aria-hidden="true" />
        <span>Back to catalog</span>
      </a>

      <div class="product-topbar-actions">
        <span class="status-pill mono">{{ productId }}</span>
        <a
          v-if="isCatalogAdmin"
          class="ui-button-secondary"
          :href="ADMIN_CATALOG_PATH"
          @click.prevent="emit('openAdmin', productId)"
        >
          <SlidersHorizontal :size="15" :stroke-width="1.75" aria-hidden="true" />
          <span>Edit presentation</span>
        </a>
      </div>
    </div>

    <StateCard
      v-if="state.kind !== 'ready'"
      :state="state"
      :endpoint="endpoint"
      :login-url="loginUrl"
      :retrying="retrying"
      :title="state.kind === 'not_enabled' ? 'Product detail not available' : undefined"
      :description="
        state.kind === 'not_enabled'
          ? 'This product is either unpublished, hidden from public detail pages, or does not exist.'
          : undefined
      "
      doc-href="/user/docs/payments.html"
      doc-label="Purchases & billing docs"
      @retry="emit('retry')"
    />

    <div v-else-if="detailData" class="product-detail-layout">
      <div class="product-detail-primary">
        <section v-if="activeImageUrl" class="ui-card product-gallery" aria-label="Product images">
          <div class="product-gallery-stage">
            <img
              class="product-gallery-main"
              :src="activeImageUrl"
              :alt="`${detailData.title} image ${activeImageIndex + 1} of ${detailData.images.length}`"
              decoding="async"
            />
          </div>

          <div
            v-if="detailData.images.length > 1"
            class="product-gallery-thumbs"
            role="group"
            aria-label="Select product image"
          >
            <button
              v-for="(imageUrl, idx) in detailData.images"
              :key="`${imageUrl}-${idx}`"
              type="button"
              data-thumb="true"
              class="product-thumb-btn"
              :aria-pressed="activeImageIndex === idx"
              :aria-label="`Show image ${idx + 1} of ${detailData.images.length}`"
              @click="activeImageIndex = idx"
              @keydown="handleThumbKeydown($event, idx)"
            >
              <img
                class="product-thumb-img"
                :src="imageUrl"
                alt=""
                loading="lazy"
                decoding="async"
              />
            </button>
          </div>
        </section>

        <section class="ui-card product-story" aria-labelledby="product-overview-heading">
          <div class="product-story-head">
            <h2 id="product-overview-heading" class="product-story-title">
              {{ detailData.title }}
            </h2>
            <p v-if="detailData.summary" class="product-story-summary">
              {{ detailData.summary }}
            </p>
          </div>

          <div v-if="paragraphs.length > 0" class="product-body">
            <p
              v-for="(paragraph, index) in paragraphs"
              :key="index"
              class="product-body-paragraph"
            >
              {{ paragraph }}
            </p>
          </div>

          <div v-if="detailData.features.length > 0" class="product-features-block">
            <h3 class="product-subhead">Included highlights</h3>
            <ul class="product-feature-list">
              <li
                v-for="(feature, index) in detailData.features"
                :key="index"
                class="product-feature-item"
              >
                <span class="product-feature-icon" aria-hidden="true">
                  <Check :size="15" :stroke-width="2" />
                </span>
                <span>{{ feature }}</span>
              </li>
            </ul>
          </div>

          <p
            v-if="!detailData.summary && paragraphs.length === 0 && detailData.features.length === 0"
            class="section-sub"
          >
            No additional presentation copy is published for this product yet.
          </p>
        </section>
      </div>

      <aside class="product-detail-aside" aria-labelledby="product-offers-heading">
        <section class="ui-card product-offers-card">
          <div class="section-head">
            <div>
              <h2 id="product-offers-heading" class="section-heading">Available Offers</h2>
              <p class="section-sub">
                Select an active offer to launch Stripe Checkout on <span class="mono">checkout.stripe.com</span>.
              </p>
            </div>
            <span class="status-pill tabular">
              {{ detailData.offers.length }}
              {{ detailData.offers.length === 1 ? 'offer' : 'offers' }}
            </span>
          </div>

          <div v-if="detailData.offers.length === 0" class="ui-card-subtle product-empty-offers">
            <div class="inline-notice-head">
              <Package :size="16" :stroke-width="1.75" aria-hidden="true" />
              <strong>No purchasable offers published</strong>
            </div>
            <p class="inline-notice-body">
              This product currently has no active prices available for online checkout.
            </p>
          </div>

          <template v-else>
            <div class="offer-list" role="radiogroup" aria-label="Available offers">
              <button
                v-for="offer in detailData.offers"
                :key="offer.id"
                type="button"
                role="radio"
                class="offer-option"
                :aria-checked="selectedOffer?.id === offer.id"
                @click="selectedOfferId = offer.id"
              >
                <div class="offer-option-top">
                  <span class="offer-option-name">{{ offer.name }}</span>
                  <span class="offer-option-price tabular">{{ formatOfferPrice(offer) }}</span>
                </div>
                <p v-if="offer.description" class="offer-option-desc">{{ offer.description }}</p>
                <div class="state-meta-row">
                  <span v-if="offer.listingBadge" class="status-pill status-pill--primary">
                    {{ offer.listingBadge }}
                  </span>
                  <span v-if="offer.kind" class="status-pill">{{ offer.kind }}</span>
                  <span v-if="offer.accessModel" class="status-pill">{{ offer.accessModel }}</span>
                  <span v-if="offer.priceCode" class="status-pill mono">{{ offer.priceCode }}</span>
                </div>
              </button>
            </div>

            <div v-if="selectedOffer" class="offer-checkout-bar">
              <div class="offer-selected-summary">
                <span class="metric-label">Selected offer</span>
                <p class="catalog-price tabular">
                  <template v-if="formatMoney(selectedOffer.unitAmount, selectedOffer.currency)">
                    {{ formatMoney(selectedOffer.unitAmount, selectedOffer.currency) }}
                    <span v-if="selectedOffer.interval" class="catalog-interval">
                      / {{ selectedOffer.interval }}
                    </span>
                  </template>
                  <template v-else>
                    <span class="catalog-interval">Pricing published at checkout</span>
                  </template>
                </p>
                <p v-if="selectedOffer.priceCode" class="metric-meta mono">
                  {{ selectedOffer.priceCode }}
                </p>
              </div>

              <span v-if="!selectedOffer.priceCode" class="status-pill">Not purchasable online</span>
              <a
                v-else-if="isClearlySignedOut"
                class="ui-button-primary offer-checkout-cta"
                :href="loginUrl"
              >
                <LogIn :size="16" :stroke-width="1.75" aria-hidden="true" />
                <span>Sign in to buy</span>
              </a>
              <button
                v-else-if="sessionState.kind === 'loading'"
                type="button"
                class="ui-button-secondary offer-checkout-cta"
                disabled
              >
                Checking session…
              </button>
              <button
                v-else
                type="button"
                class="ui-button-primary offer-checkout-cta"
                @click="emit('startCheckout', selectedOffer)"
              >
                <ShoppingBag :size="16" :stroke-width="1.75" aria-hidden="true" />
                <span>Checkout selected offer</span>
              </button>
            </div>
          </template>
        </section>
      </aside>
    </div>
  </div>
</template>
