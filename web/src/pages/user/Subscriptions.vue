<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { CreditCard, ExternalLink } from '@lucide/vue';
import { useResource } from '../../lib/resource';
import { identity } from '../../lib/session';
import { dateOnly, money } from '../../lib/format';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import AppIdentity from '../../components/AppIdentity.vue';

defineProps<{ base: string; uuid: string }>();
type Subscription = { id: string; app_id: string; plan_id: string; plan_name: string; status: string; current_period_end: number | null; cancel_at_period_end: boolean;
  interval: string | null; unit_amount: number | null; currency: string | null; access_until: number | null; active: boolean };
const subs = useResource<{ items: Subscription[] }>(() => '/v1/me/subscriptions');
const opening = ref(false);
async function portal() {
  if (opening.value) return;
  opening.value = true;
  try {
    const response = await fetch('/v1/billing/portal', { method: 'POST', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error();
    const target = new URL((await response.json()).url);
    if (target.origin !== 'https://billing.stripe.com' || target.username || target.password || !/^\/p\/session(?:\/|$)/.test(target.pathname)) throw new Error();
    window.location.assign(target.href);
  } catch { toast('Stripe could not open the billing portal. Try again in a moment.', 'error'); opening.value = false; }
}
onMounted(subs.load);
</script>

<template>
  <PageHeader title="Subscriptions" description="Plans you pay for regularly, when they renew and how long access lasts.">
    <button v-if="identity?.portal_available" type="button" class="btn btn-secondary" :disabled="opening" @click="portal"><span v-if="opening" class="spinner" aria-hidden="true" /><CreditCard v-else :size="16" aria-hidden="true" />Manage payment and cancellation</button>
  </PageHeader>
  <StateView :state="subs.state.value" :error="subs.error.value" :has-data="!!subs.data.value" label="subscriptions" @retry="subs.load">
    <EmptyState v-if="!subs.data.value?.items.length" :icon="CreditCard" title="No subscriptions" description="Subscription plans for Apps are available in the store. Lifetime purchases don’t appear here."><a class="btn btn-primary" href="/store">Browse plans</a></EmptyState>
    <div v-else class="stack">
      <article v-for="sub in subs.data.value.items" :key="sub.id" class="value-card">
        <div class="row-between"><AppIdentity :app-id="sub.app_id" :name="sub.plan_name" :sub="sub.app_id" /><StatusBadge :status="sub.status" /></div>
        <dl class="kv">
          <dt>Price</dt><dd class="tabular">{{ sub.unit_amount !== null && sub.currency ? money(sub.unit_amount, sub.currency) + (sub.interval === 'year' ? ' per year' : ' per month') : '—' }}</dd>
          <dt>{{ sub.cancel_at_period_end ? 'Ends on' : 'Renews on' }}</dt><dd>{{ dateOnly(sub.current_period_end) }}</dd>
          <dt>Access until</dt><dd>{{ dateOnly(sub.access_until) }} <span class="subtle-text">(includes a short grace period after each paid period)</span></dd>
        </dl>
        <p v-if="sub.cancel_at_period_end" class="callout" data-tone="neutral">Cancellation is scheduled. You keep access until the end of the period you paid for.</p>
        <p v-if="sub.status === 'past_due'" class="callout" data-tone="warning">The last renewal payment failed. Update your payment method in the Stripe portal to keep access.</p>
      </article>
      <p class="subtle-text">Change your payment method or cancel in the secure Stripe portal. Cancelling keeps access until the end of the paid period. <a href="/user/docs/en/payments.html#manage-subscription">Subscription help <ExternalLink :size="12" aria-hidden="true" style="display:inline" /></a></p>
    </div>
  </StateView>
</template>
