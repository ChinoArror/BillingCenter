<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { Check, Info, LogIn, PackageOpen, ShoppingBag } from '@lucide/vue';
import type { CatalogItem } from '../../lib/api-types';
import { buildProductPath, parseCatalogResponse } from '../../lib/billing-api';
import { useResource } from '../../lib/resource';
import { identity, loginPath, session, signedOut } from '../../lib/session';
import { money } from '../../lib/format';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import AppIdentity from '../../components/AppIdentity.vue';
import CheckoutDialog from './CheckoutDialog.vue';

// Purchase-oriented catalog: one card per product, lifetime vs monthly/annual pricing, and what the visitor already owns.
const catalog = useResource<{ items: CatalogItem[] }>(() => '/v1/catalog', { transform: body => parseCatalogResponse(body) ?? { items: [] } });
type Entitlement = { app_id: string; source: string; permanent: boolean };
const owned = ref<Map<string, Entitlement[]>>(new Map());
const interval = reactive<Record<string, 'month' | 'year'>>({});
const checkout = ref<{ item: CatalogItem; name: string } | null>(null);
const canceled = new URLSearchParams(location.search).get('checkout') === 'canceled';
// /store?app=<id> (linked from Aryuki Account when an App needs a purchase or plan) shows that App's offers first.
const focusApp = ref(new URLSearchParams(location.search).get('app'));
const products = computed(() => {
  const map = new Map<string, { key: string; name: string; description: string | null; appId: string; kind: string; items: CatalogItem[]; image: string | null; badge: string | null; detail: boolean; productId: string | null }>();
  for (const item of catalog.data.value?.items ?? []) {
    const key = item.productId ?? item.id;
    const entry = map.get(key) ?? { key, name: item.name, description: item.description, appId: item.appId ?? key, kind: item.kind ?? item.accessModel ?? '', items: [], image: item.listingImageUrl, badge: item.listingBadge, detail: item.detailAvailable, productId: item.productId };
    entry.items.push(item); map.set(key, entry);
  }
  return [...map.values()];
});
const focused = computed(() => focusApp.value && products.value.some(product => product.appId === focusApp.value) ? products.value.filter(product => product.appId === focusApp.value) : products.value);
const lifetime = computed(() => focused.value.filter(product => !product.items.some(item => item.interval)));
const plans = computed(() => focused.value.filter(product => product.items.some(item => item.interval)));
function offer(product: (typeof products.value)[number]) {
  if (!product.items.some(item => item.interval)) return product.items[0];
  const want = interval[product.key] ?? 'month';
  return product.items.find(item => item.interval === want) ?? product.items[0];
}
function ownership(appId: string, subscription: boolean) {
  const grants = owned.value.get(appId) ?? [];
  if (!grants.length) return null;
  if (grants.some(g => g.permanent)) return 'You own this App';
  if (grants.some(g => g.source === 'free')) return 'Free — already available to you';
  return subscription && grants.some(g => g.source.includes('subscription')) ? 'You’re subscribed' : 'You already have access';
}
const yearlySaving = (product: (typeof products.value)[number]) => {
  const month = product.items.find(item => item.interval === 'month')?.unitAmount;
  const year = product.items.find(item => item.interval === 'year')?.unitAmount;
  return month && year && year < month * 12 ? Math.round((1 - year / (month * 12)) * 100) : null;
};
onMounted(async () => {
  await Promise.all([catalog.load(), session.state.kind === 'loading' ? new Promise(r => setTimeout(r, 300)) : null]);
  if (identity.value && identity.value.principal_kind !== 'admin') {
    const response = await fetch('/v1/me/entitlements', { credentials: 'same-origin' }).catch(() => null);
    if (response?.ok) {
      const map = new Map<string, Entitlement[]>();
      for (const item of (await response.json()).items as Entitlement[]) map.set(item.app_id, [...(map.get(item.app_id) ?? []), item]);
      owned.value = map;
    }
  }
});
</script>

<template>
  <div class="store-wrap">
    <section class="store-hero">
      <h1>Apps and plans for your Aryuki account</h1>
      <p>Buy an App once and keep it, or subscribe to plans that include more. Payment is handled by Stripe, which shows the final amount, including any tax, before you pay.</p>
    </section>
    <div v-if="canceled" class="callout" data-tone="neutral" style="margin-bottom:24px"><Info :size="18" aria-hidden="true" /><div class="callout-body"><strong>Checkout canceled</strong><span>No payment was taken. You can start again whenever you’re ready.</span></div></div>
    <StateView :state="catalog.state.value" :error="catalog.error.value" :has-data="!!catalog.data.value" label="store" :skeleton-rows="3" @retry="catalog.load">
      <EmptyState v-if="!products.length" :icon="PackageOpen" title="Nothing is on sale right now" description="Apps and plans appear here when they go on sale. Apps you already have are listed in your Billing workspace.">
        <a class="btn btn-secondary" href="/user">Open your Billing</a>
      </EmptyState>
      <template v-else>
        <p v-if="focusApp && focused.length !== products.length" class="callout" data-tone="info"><span>Showing offers for {{ focused[0]?.name }}.</span> <a href="/store" @click.prevent="focusApp = null">Show all Apps</a></p>
        <template v-for="section in [{ id: 'lifetime', title: 'Buy once', note: 'Lifetime access to an App with a one-time payment.', list: lifetime }, { id: 'plans', title: 'Subscription plans', note: 'Billed monthly or yearly. Cancel any time.', list: plans }]" :key="section.id">
          <div v-if="section.list.length" class="store-section-title"><h2>{{ section.title }}</h2><span class="subtle-text">{{ section.note }}</span></div>
          <div v-if="section.list.length" class="catalog">
            <article v-for="product in section.list" :key="product.key" class="product-card">
              <a v-if="product.image" class="product-media" :href="product.detail && product.productId ? buildProductPath(product.productId) : undefined"><img :src="product.image" alt="" loading="lazy"></a>
              <div class="product-body">
                <div class="row-between" style="align-items:flex-start;flex-wrap:nowrap">
                  <AppIdentity :app-id="product.appId" :name="product.name" :sub="section.id === 'plans' ? 'Subscription' : 'Lifetime access'" />
                  <span v-if="product.badge" class="badge" data-tone="accent">{{ product.badge }}</span>
                </div>
                <p v-if="product.description">{{ product.description }}</p>
                <div v-if="product.items.length > 1" class="segmented interval-toggle" role="group" :aria-label="'Billing period for ' + product.name">
                  <button type="button" :aria-pressed="(interval[product.key] ?? 'month') === 'month'" @click="interval[product.key] = 'month'">Monthly</button>
                  <button type="button" :aria-pressed="interval[product.key] === 'year'" @click="interval[product.key] = 'year'">Yearly<template v-if="yearlySaving(product)"> · save {{ yearlySaving(product) }}%</template></button>
                </div>
                <a v-if="product.detail && product.productId" :href="buildProductPath(product.productId)" class="subtle-text">Details and features</a>
              </div>
              <div class="product-foot">
                <span class="price"><strong>{{ money(offer(product).unitAmount, offer(product).currency) }}</strong><small>{{ offer(product).interval ? 'per ' + offer(product).interval : 'one-time' }}</small></span>
                <span v-if="ownership(product.appId, section.id === 'plans')" class="badge" data-tone="success"><Check :size="13" aria-hidden="true" />{{ ownership(product.appId, section.id === 'plans') }}</span>
                <a v-else-if="signedOut" class="btn btn-primary" :href="loginPath()"><LogIn :size="16" aria-hidden="true" />Sign in to buy</a>
                <span v-else-if="identity?.principal_kind === 'admin'" class="subtle-text">Administrators can’t purchase</span>
                <button v-else-if="offer(product).priceCode" type="button" class="btn btn-primary" :disabled="session.state.kind === 'loading'" @click="checkout = { item: offer(product), name: product.name }"><ShoppingBag :size="16" aria-hidden="true" />{{ section.id === 'plans' ? 'Subscribe' : 'Buy' }}</button>
                <span v-else class="badge">Not available online</span>
              </div>
            </article>
          </div>
        </template>
      </template>
    </StateView>
  </div>
  <CheckoutDialog :item="checkout?.item ?? null" :product-name="checkout?.name ?? ''" @close="checkout = null" />
</template>
