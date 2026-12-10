<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { Check, Info, LogIn, PackageOpen, ShoppingBag, Sparkles } from '@lucide/vue';
import type { CatalogItem, CatalogResponse } from '../../lib/api-types';
import { parseCatalogResponse } from '../../lib/billing-api';
import { useResource } from '../../lib/resource';
import { identity, loginPath, session, signedOut } from '../../lib/session';
import { money } from '../../lib/format';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import AppIdentity from '../../components/AppIdentity.vue';
import CheckoutDialog from './CheckoutDialog.vue';
import ProductWindow, { type StoreProduct } from './ProductWindow.vue';
import StartedCheckouts from '../../components/StartedCheckouts.vue';
import TopUpDialog from './TopUpDialog.vue';
import { credits } from '../../lib/credits';

// Purchase-oriented catalog: one card per product, lifetime vs monthly/annual pricing, and what the visitor already owns.
const catalog = useResource<CatalogResponse>(() => '/v1/catalog', { transform: body => parseCatalogResponse(body) ?? { items: [] } });
// The AI credit top-up (customer-chosen amount), shown while the owner has it on.
const topup = computed(() => catalog.data.value?.topup ?? null);
const toppingUp = ref(false);
type Entitlement = { app_id: string; source: string; permanent: boolean };
const owned = ref<Map<string, Entitlement[]>>(new Map());
const interval = reactive<Record<string, 'month' | 'year'>>({});
const checkout = ref<{ item: CatalogItem; name: string } | null>(null);
// The product window opened by clicking a card (not its buttons or links).
const viewing = ref<(StoreProduct & { appId: string; plan: boolean }) | null>(null);
function openCard(event: MouseEvent, product: StoreProduct & { appId: string }, plan: boolean) {
  if ((event.target as HTMLElement).closest('a, button, input, label')) return;
  viewing.value = { ...product, plan };
}
// Enter or Space on the focused card (not on a button inside it) opens the product window.
function onCardKey(event: KeyboardEvent, product: StoreProduct & { appId: string }, plan: boolean) {
  if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
  event.preventDefault();
  viewing.value = { ...product, plan };
}
const canceled = new URLSearchParams(location.search).get('checkout') === 'canceled';
// /store?app=<id> (linked from Aryuki Account when an App needs a purchase or plan) shows that App's offers first.
const focusApp = ref(new URLSearchParams(location.search).get('app'));
const products = computed(() => {
  const map = new Map<string, StoreProduct & { appId: string; kind: string; badge: string | null }>();
  for (const item of catalog.data.value?.items ?? []) {
    const key = item.productId ?? item.id;
    const entry = map.get(key) ?? { key, name: item.name, description: item.description, appId: item.appId ?? key, kind: item.kind ?? item.accessModel ?? '', items: [], image: item.listingImageUrl, imageRatio: item.listingImageRatio, badge: item.listingBadge, detail: item.detailAvailable, productId: item.productId };
    entry.items.push(item); map.set(key, entry);
  }
  return [...map.values()];
});
const focused = computed(() => focusApp.value && products.value.some(product => product.appId === focusApp.value) ? products.value.filter(product => product.appId === focusApp.value) : products.value);
const packs = computed(() => focused.value.filter(product => product.kind === 'gift_bundle'));
const lifetime = computed(() => focused.value.filter(product => product.kind !== 'gift_bundle' && !product.items.some(item => item.interval)));
const groupOf = (product: (typeof products.value)[number]) => product.items.find(item => item.planGroup)?.planGroup ?? 'app';
const plans = computed(() => focused.value.filter(product => product.items.some(item => item.interval) && groupOf(product) === 'app'));
// Platform plans: one AI plan (tier) and one storage plan per person, used in every App.
const aiPlans = computed(() => focused.value.filter(product => product.items.some(item => item.interval) && groupOf(product) === 'ai'));
const storagePlans = computed(() => focused.value.filter(product => product.items.some(item => item.interval) && groupOf(product) === 'storage'));
const isPlan = (section: string) => section === 'plans' || section === 'ai' || section === 'storage';
type MySubscription = { plan_id: string; plan_group?: string | null; active: boolean; plan_name: string };
const mySubscriptions = ref<MySubscription[]>([]);
/** For platform plans: this plan is the person's, or they hold another plan of the same group. */
function platformOwnership(product: (typeof products.value)[number]) {
  const group = groupOf(product);
  if (group === 'app') return null;
  const planId = product.key.replace(/^sub_/, '');
  const live = mySubscriptions.value.filter(sub => sub.active && sub.plan_group === group);
  if (live.some(sub => sub.plan_id === planId)) return 'Your current plan';
  return live.length ? 'You have ' + live[0].plan_name : null;
}
const ownedLabel = (product: (typeof products.value)[number], section: string) => groupOf(product) !== 'app' ? platformOwnership(product) : ownership(product.appId, isPlan(section));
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
    const subs = await fetch('/v1/me/subscriptions', { credentials: 'same-origin' }).catch(() => null);
    if (subs?.ok) mySubscriptions.value = (await subs.json()).items as MySubscription[];
  }
});
</script>

<template>
  <div class="store-wrap">
    <section class="store-hero">
      <h1>Apps and plans for your Aryuki account</h1>
      <p>Buy an App once and keep it, or subscribe to plans that include more. Payment is handled by Stripe, which shows the final amount, including any tax, before you pay. <a href="/user/docs/en/payments.html">How buying works</a></p>
    </section>
    <div v-if="canceled" class="callout" data-tone="neutral" style="margin-bottom:24px"><Info :size="18" aria-hidden="true" /><div class="callout-body"><strong>Checkout canceled</strong><span>No payment was taken. You can start again whenever you’re ready.</span></div></div>
    <StartedCheckouts v-if="identity && identity.principal_kind !== 'admin'" :key="'started-' + (checkout ? 1 : 0)" />
    <StateView :state="catalog.state.value" :error="catalog.error.value" :has-data="!!catalog.data.value" label="store" :skeleton-rows="3" @retry="catalog.load">
      <EmptyState v-if="!products.length && !topup" :icon="PackageOpen" title="Nothing is on sale right now" description="Apps and plans appear here when they go on sale. Apps you already have are listed in your Billing workspace.">
        <a class="btn btn-secondary" href="/user">Open your Billing</a>
      </EmptyState>
      <template v-else>
        <template v-if="topup && !(focusApp && focused.length !== products.length)">
          <div class="store-section-title"><h2>AI credits</h2><span class="subtle-text">Top up once and use the credits in any App on your account.</span></div>
          <article class="product-card topup-card">
            <div class="product-body">
              <div class="row-between" style="align-items:flex-start;flex-wrap:nowrap">
                <div class="topup-card-id"><span class="topup-card-icon" aria-hidden="true"><Sparkles :size="18" /></span><span><strong>AI credits top-up</strong><small>Choose your amount</small></span></div>
              </div>
              <p>Pay {{ money(topup.min * 100, topup.currency) }} to {{ money(topup.max * 100, topup.currency) }} and get {{ credits(topup.unitsPerHkd * 100) }} AI credits for every HK$100 (1 credit = US$1 of AI usage). Credits are valid for a year.</p>
            </div>
            <div class="product-foot">
              <span class="price"><strong>From {{ money(topup.min * 100, topup.currency) }}</strong><small>one-time</small></span>
              <a v-if="signedOut" class="btn btn-primary" :href="loginPath()"><LogIn :size="16" aria-hidden="true" />Sign in to top up</a>
              <span v-else-if="identity?.principal_kind === 'admin'" class="subtle-text">Administrators can’t purchase</span>
              <button v-else type="button" class="btn btn-primary" :disabled="session.state.kind === 'loading'" @click="toppingUp = true"><Sparkles :size="16" aria-hidden="true" />Top up</button>
            </div>
          </article>
        </template>
        <p v-if="focusApp && focused.length !== products.length" class="callout" data-tone="info"><span>Showing offers for {{ focused[0]?.name }}.</span> <a href="/store" @click.prevent="focusApp = null">Show all Apps</a></p>
        <template v-for="section in [{ id: 'lifetime', title: 'Buy once', note: 'Lifetime access to an App with a one-time payment.', list: lifetime }, { id: 'ai', title: 'AI plans', note: 'More AI usage in every App, refilled every 5 hours and every week. One AI plan at a time.', list: aiPlans }, { id: 'storage', title: 'Storage plans', note: 'More storage shared by every App, for as long as you subscribe.', list: storagePlans }, { id: 'plans', title: 'App subscriptions', note: 'Billed monthly or yearly. Cancel any time.', list: plans }, { id: 'packs', title: 'Packs and extras', note: 'One-time purchases that add AI credits, storage and more to your account.', list: packs }]" :key="section.id">
          <div v-if="section.list.length" :id="section.id" class="store-section-title"><h2>{{ section.title }}</h2><span class="subtle-text">{{ section.note }}</span></div>
          <div v-if="section.list.length" class="catalog">
            <article v-for="product in section.list" :key="product.key" class="product-card" data-clickable tabindex="0" :aria-label="'Details for ' + product.name"
              @click="openCard($event, product, isPlan(section.id))" @keydown="onCardKey($event, product, isPlan(section.id))">
              <div v-if="product.image" class="product-media" :style="{ '--card-ratio': product.imageRatio.replace(':', ' / ') }"><img :src="product.image" alt="" loading="lazy"></div>
              <div class="product-body">
                <div class="row-between" style="align-items:flex-start;flex-wrap:nowrap">
                  <AppIdentity :app-id="product.appId" :name="product.name" :sub="section.id === 'ai' ? 'AI plan' : section.id === 'storage' ? 'Storage plan' : isPlan(section.id) ? 'Subscription' : section.id === 'packs' ? 'One-time pack' : 'Lifetime access'" />
                  <span v-if="product.badge" class="badge" data-tone="accent">{{ product.badge }}</span>
                </div>
                <p v-if="product.description">{{ product.description }}</p>
                <div v-if="product.items.length > 1" class="segmented interval-toggle" role="group" :aria-label="'Billing period for ' + product.name">
                  <button type="button" :aria-pressed="(interval[product.key] ?? 'month') === 'month'" @click="interval[product.key] = 'month'">Monthly</button>
                  <button type="button" :aria-pressed="interval[product.key] === 'year'" @click="interval[product.key] = 'year'">Yearly<template v-if="yearlySaving(product)"> · save {{ yearlySaving(product) }}%</template></button>
                </div>
                <button type="button" class="link-button subtle-text" style="justify-self:start" @click="viewing = { ...product, plan: isPlan(section.id) }">Details and features</button>
              </div>
              <div class="product-foot">
                <span class="price"><strong>{{ money(offer(product).unitAmount, offer(product).currency) }}</strong><small>{{ offer(product).interval ? 'per ' + offer(product).interval : 'one-time' }}</small></span>
                <span v-if="ownedLabel(product, section.id)" class="badge" data-tone="success"><Check :size="13" aria-hidden="true" />{{ ownedLabel(product, section.id) }}</span>
                <a v-else-if="signedOut" class="btn btn-primary" :href="loginPath()"><LogIn :size="16" aria-hidden="true" />Sign in to buy</a>
                <span v-else-if="identity?.principal_kind === 'admin'" class="subtle-text">Administrators can’t purchase</span>
                <button v-else-if="offer(product).priceCode" type="button" class="btn btn-primary" :disabled="session.state.kind === 'loading'" @click="checkout = { item: offer(product), name: product.name }"><ShoppingBag :size="16" aria-hidden="true" />{{ isPlan(section.id) ? 'Subscribe' : 'Buy' }}</button>
                <span v-else class="badge">Not available online</span>
              </div>
            </article>
          </div>
        </template>
      </template>
    </StateView>
  </div>
  <ProductWindow :product="viewing" :owned="viewing ? ownership(viewing.appId, viewing.plan) : null" @close="viewing = null" @buy="item => { checkout = { item, name: viewing!.name }; }" />
  <CheckoutDialog :item="checkout?.item ?? null" :product-name="checkout?.name ?? ''" @close="checkout = null" />
  <TopUpDialog :offer="topup" :open="toppingUp" @close="toppingUp = false" />
</template>

<style scoped>
.topup-card { max-width: 560px; margin-bottom: var(--space-8, 32px); background: linear-gradient(135deg, var(--accent-soft), transparent 60%), var(--surface); }
.topup-card-id { display: flex; gap: 12px; align-items: center; }
.topup-card-id > span:last-child { display: grid; gap: 1px; }
.topup-card-id small { color: var(--text-2); font-size: var(--text-sm); }
.topup-card-icon { width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; color: #fff; background: linear-gradient(135deg, #6366f1, #0ea5e9); box-shadow: 0 6px 14px -6px rgb(79 70 229 / .6); }
</style>
