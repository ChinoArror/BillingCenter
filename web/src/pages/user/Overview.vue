<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ArrowRight, CreditCard, Gauge, LayoutGrid, RefreshCcw, ShieldCheck, Sparkles, Store, TriangleAlert } from '@lucide/vue';
import { useResource } from '../../lib/resource';
import { accountOrigin } from '../../lib/session';
import { count, dateOnly, money, relative } from '../../lib/format';
import { credits } from '../../lib/credits';
import AppIdentity from '../../components/AppIdentity.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';

const props = defineProps<{ base: string; uuid: string }>();
type Usage = { session: { remaining_percent: number; resets_at: string | null; included?: boolean }; weekly: { remaining_percent: number; resets_at: string | null; included?: boolean };
  extra_credits: { available: number | string }; allow_extra_usage: boolean; reset_cards?: { available: number } };
type Entitlement = { app_id: string; app_name: string | null; access_model: string; source: string; permanent: boolean; valid_until: number | null };
type Order = { order_id: string; product_name: string | null; app_id: string; unit_amount: number; quantity: number; currency: string; status: string; created_at: string; order_kind: string };
type Subscription = { id: string; plan_name: string; app_id: string; status: string; current_period_end: number | null; cancel_at_period_end: boolean; active: boolean };
const usage = useResource<Usage>(() => '/v1/me/usage');
const apps = useResource<{ items: Entitlement[] }>(() => '/v1/me/entitlements');
const orders = useResource<{ items: Order[] }>(() => '/v1/me/orders');
const subs = useResource<{ items: Subscription[] }>(() => '/v1/me/subscriptions');
const profile = ref<{ display_name: string } | null>(null);
const openCheckouts = computed(() => (orders.data.value?.items ?? []).filter(order => ['open', 'pending', 'held', 'dispatching'].includes(order.status)));
const allowance = computed(() => {
  const u = usage.data.value;
  if (!u) return null;
  if (u.session.included === false && u.weekly.included === false) return null;
  return Math.min(u.session.remaining_percent, u.weekly.remaining_percent);
});
const activeSub = computed(() => (subs.data.value?.items ?? []).find(item => item.active));
const sourceLabel = (item: Entitlement) => item.source === 'free' ? 'Free' : item.source.includes('subscription') ? 'Subscription' : item.source.includes('gift') ? 'Gift' : item.permanent ? 'Lifetime' : 'Access';
onMounted(async () => {
  await Promise.all([usage.load(), apps.load(), orders.load(), subs.load(),
    fetch('/v1/me/profile', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).then(v => { profile.value = v; }).catch(() => null)]);
});
</script>

<template>
  <header class="page-head">
    <div class="page-head-copy">
      <h1>{{ profile?.display_name ? 'Hello, ' + profile.display_name.split(' ')[0] : 'Your Billing' }}</h1>
      <p>Your Apps, AI allowance, subscriptions and purchases in one place.</p>
    </div>
    <div class="page-head-actions"><a class="btn btn-primary" href="/store"><Store :size="16" aria-hidden="true" />Browse the store</a></div>
  </header>

  <div v-if="openCheckouts.length" class="callout" data-tone="warning">
    <TriangleAlert :size="18" aria-hidden="true" />
    <div class="callout-body"><strong>{{ openCheckouts.length === 1 ? 'A checkout was not completed' : openCheckouts.length + ' checkouts were not completed' }}</strong>
      <span>{{ openCheckouts.map(o => o.product_name ?? o.app_id).join(', ') }}. Unfinished checkouts expire automatically and you are not charged. You can start again from the store.</span>
      <div class="callout-actions"><a class="btn btn-secondary btn-sm" :href="base + '/transactions'">View transactions</a></div></div>
  </div>

  <section class="value-grid" aria-label="At a glance">
    <a class="value-card" :href="base + '/apps'" style="text-decoration:none;color:inherit">
      <h2><LayoutGrid :size="16" aria-hidden="true" />Apps you can use</h2>
      <span v-if="apps.state.value === 'loading'" class="skeleton" style="height:36px;width:60px" />
      <span v-else class="value-big">{{ apps.data.value ? count(apps.data.value.items.length) : '—' }}</span>
      <span class="value-sub">Lifetime, subscription, gifted and free Apps</span>
    </a>
    <a class="value-card" :href="base + '/usage'" style="text-decoration:none;color:inherit">
      <h2><Gauge :size="16" aria-hidden="true" />AI allowance</h2>
      <span v-if="usage.state.value === 'loading'" class="skeleton" style="height:36px;width:120px" />
      <template v-else-if="usage.data.value">
        <span class="value-big">{{ allowance === null ? 'Not included' : allowance + '% left' }}</span>
        <span class="value-sub">{{ allowance === null ? 'Your plans don’t include a 5-hour or weekly AI allowance.' : 'Lowest of your 5-hour and weekly windows' }}</span>
      </template>
      <span v-else class="value-sub">Unavailable right now</span>
    </a>
    <a class="value-card" :href="base + '/usage'" style="text-decoration:none;color:inherit">
      <h2><Sparkles :size="16" aria-hidden="true" />Extra AI credits</h2>
      <span v-if="usage.state.value === 'loading'" class="skeleton" style="height:36px;width:100px" />
      <template v-else-if="usage.data.value"><span class="value-big">{{ credits(usage.data.value.extra_credits.available) }}</span><span class="value-sub">Kept separately; plan resets never clear them</span></template>
      <span v-else class="value-sub">Unavailable right now</span>
    </a>
    <a class="value-card" :href="base + '/subscriptions'" style="text-decoration:none;color:inherit">
      <h2><CreditCard :size="16" aria-hidden="true" />Subscription</h2>
      <span v-if="subs.state.value === 'loading'" class="skeleton" style="height:36px;width:140px" />
      <template v-else-if="activeSub"><span class="value-big" style="font-size:var(--text-2xl)">{{ activeSub.plan_name }}</span>
        <span class="value-sub">{{ activeSub.cancel_at_period_end ? 'Ends' : 'Renews' }} {{ dateOnly(activeSub.current_period_end) }}</span></template>
      <template v-else-if="subs.data.value"><span class="value-big" style="font-size:var(--text-2xl)">None</span><span class="value-sub">Subscription plans are available in the store</span></template>
      <span v-else class="value-sub">Unavailable right now</span>
    </a>
  </section>

  <section class="split">
    <div class="stack">
      <div class="row-between"><h2 style="font-size:var(--text-xl)">Your Apps</h2><a :href="base + '/apps'" class="btn btn-ghost btn-sm">All Apps <ArrowRight :size="14" aria-hidden="true" /></a></div>
      <div v-if="apps.state.value === 'loading'" class="stack-sm"><span v-for="n in 3" :key="n" class="skeleton" style="height:64px" /></div>
      <div v-else-if="apps.data.value?.items.length" class="grid-2">
        <div v-for="app in apps.data.value.items.slice(0, 6)" :key="app.app_id + app.source" class="app-tile">
          <AppIdentity :app-id="app.app_id" :name="app.app_name" :sub="sourceLabel(app) + (app.valid_until && !app.permanent ? ' · until ' + dateOnly(app.valid_until) : '')" />
        </div>
      </div>
      <p v-else-if="apps.data.value" class="muted">You don’t have any Apps yet. <a href="/store">Browse the store</a>.</p>
      <p v-else class="muted">Your Apps could not be loaded. <button class="link-button" type="button" @click="apps.load">Try again</button></p>
    </div>
    <div class="stack">
      <div class="row-between"><h2 style="font-size:var(--text-xl)">Recent purchases</h2><a :href="base + '/transactions'" class="btn btn-ghost btn-sm">All <ArrowRight :size="14" aria-hidden="true" /></a></div>
      <div v-if="orders.state.value === 'loading'" class="stack-sm"><span v-for="n in 3" :key="n" class="skeleton" style="height:52px" /></div>
      <div v-else-if="orders.data.value?.items.length" class="list">
        <a v-for="order in orders.data.value.items.slice(0, 4)" :key="order.order_id" class="list-row" :href="base + '/transactions?order=' + encodeURIComponent(order.order_id)">
          <span class="list-row-main"><span class="truncate">{{ order.product_name ?? order.app_id }}</span><span>{{ relative(order.created_at) }}</span></span>
          <span class="list-row-side"><span class="tabular">{{ money(order.unit_amount * order.quantity, order.currency) }}</span><StatusBadge :status="order.status" /></span>
        </a>
      </div>
      <p v-else-if="orders.data.value" class="muted">No purchases yet.</p>
      <p v-else class="muted">Purchases could not be loaded. <button class="link-button" type="button" @click="orders.load">Try again</button></p>
      <div class="list">
        <a class="list-row" :href="base + '/reset-cards'"><RefreshCcw :size="18" aria-hidden="true" /><span class="list-row-main"><span>Reset cards</span><span>{{ usage.data.value?.reset_cards ? usage.data.value.reset_cards.available + ' available' : 'Refresh a usage window early' }}</span></span><ArrowRight :size="16" aria-hidden="true" /></a>
        <a class="list-row" :href="accountOrigin + '/user/0/security'"><ShieldCheck :size="18" aria-hidden="true" /><span class="list-row-main"><span>Account security</span><span>Sign-in, devices and 2-Step Verification</span></span><ArrowRight :size="16" aria-hidden="true" /></a>
      </div>
    </div>
  </section>
</template>
