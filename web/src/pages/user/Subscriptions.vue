<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ArrowDownRight, ArrowUpRight, CreditCard, ExternalLink, Repeat } from '@lucide/vue';
import { useResource } from '../../lib/resource';
import { identity } from '../../lib/session';
import { bytes, dateOnly, money } from '../../lib/format';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import AppIdentity from '../../components/AppIdentity.vue';
import UiModal from '../../components/ui/UiModal.vue';

defineProps<{ base: string; uuid: string }>();
type Subscription = { id: string; app_id: string; plan_id: string; plan_name: string; status: string; current_period_end: number | null; cancel_at_period_end: boolean;
  interval: string | null; unit_amount: number | null; currency: string | null; access_until: number | null; active: boolean;
  plan_group?: 'app' | 'ai' | 'storage' | null; pending_plan_id?: string | null; pending_plan_name?: string | null; change_options?: ChangeOption[] };
type ChangeOption = { plan_id: string; name: string; unit_amount: number; currency: string; interval: string; direction: 'upgrade' | 'downgrade';
  entitlement: { ai_allowance?: { session_units: number; weekly_units: number }; storage_bytes?: number } };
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

// Changing between platform plans (AI plans, storage plans): an upgrade applies now and Stripe charges the pro-rated
// difference for the rest of this period; a downgrade starts at the next renewal and the current plan stays until then.
const changing = ref<Subscription | null>(null);
const choice = ref<string | null>(null);
const busy = ref(false);
const changeError = ref('');
const selected = computed(() => changing.value?.change_options?.find(option => option.plan_id === choice.value) ?? null);
const groupLabel = (sub: Subscription) => sub.plan_group === 'ai' ? 'AI plan' : sub.plan_group === 'storage' ? 'Storage plan' : sub.app_id;
function openChange(sub: Subscription) { changing.value = sub; choice.value = null; changeError.value = ''; }
async function confirmChange() {
  const sub = changing.value; const option = selected.value;
  if (!sub || !option || busy.value) return;
  busy.value = true; changeError.value = '';
  const response = await fetch(`/v1/me/subscriptions/${sub.id}/change`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ plan_id: option.plan_id, confirm: true }) }).catch(() => null);
  const body = response ? await response.json().catch(() => ({})) : {};
  busy.value = false;
  if (response?.ok && body.state === 'applied') { toast(`You’re on ${option.name} now.`); changing.value = null; await subs.load(); return; }
  if (response?.ok && body.state === 'scheduled') { toast(`${option.name} starts on ${dateOnly(body.effective_at)}. You keep ${sub.plan_name} until then.`); changing.value = null; await subs.load(); return; }
  changeError.value = response?.status === 402 ? 'Your bank needs you to confirm the payment. Update or confirm your payment method in the Stripe portal, then try again.'
    : body.code === 'plan_change_unavailable' ? 'That plan isn’t available for your billing period any more.' : 'The plan couldn’t be changed. Nothing was charged. Please try again.';
}
async function keepPlan(sub: Subscription) {
  const response = await fetch(`/v1/me/subscriptions/${sub.id}/change`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ plan_id: sub.plan_id, confirm: true }) }).catch(() => null);
  if (response?.ok) { toast(`You’ll stay on ${sub.plan_name}.`); await subs.load(); } else toast('The scheduled change couldn’t be cancelled. Please try again.', 'error');
}
</script>

<template>
  <PageHeader title="Subscriptions" description="Plans you pay for regularly, when they renew and how long access lasts.">
    <button v-if="identity?.portal_available" type="button" class="btn btn-secondary" :disabled="opening" @click="portal"><span v-if="opening" class="spinner" aria-hidden="true" /><CreditCard v-else :size="16" aria-hidden="true" />Manage payment and cancellation</button>
  </PageHeader>
  <StateView :state="subs.state.value" :error="subs.error.value" :has-data="!!subs.data.value" label="subscriptions" @retry="subs.load">
    <EmptyState v-if="!subs.data.value?.items.length" :icon="CreditCard" title="No subscriptions" description="Subscription plans for Apps are available in the store. Lifetime purchases don’t appear here."><a class="btn btn-primary" href="/store">Browse plans</a></EmptyState>
    <div v-else class="stack">
      <article v-for="sub in subs.data.value.items" :key="sub.id" class="value-card">
        <div class="row-between"><AppIdentity :app-id="sub.app_id" :name="sub.plan_name" :sub="groupLabel(sub)" /><span class="row" style="gap:8px"><StatusBadge :status="sub.status" />
          <button v-if="sub.change_options?.length" type="button" class="btn btn-secondary btn-sm" @click="openChange(sub)"><Repeat :size="14" aria-hidden="true" />Change plan</button></span></div>
        <dl class="kv">
          <dt>Price</dt><dd class="tabular">{{ sub.unit_amount !== null && sub.currency ? money(sub.unit_amount, sub.currency) + (sub.interval === 'year' ? ' per year' : ' per month') : '—' }}</dd>
          <dt>{{ sub.cancel_at_period_end ? 'Ends on' : 'Renews on' }}</dt><dd>{{ dateOnly(sub.current_period_end) }}</dd>
          <dt>Access until</dt><dd>{{ dateOnly(sub.access_until) }} <span class="subtle-text">(includes a short grace period after each paid period)</span></dd>
        </dl>
        <div v-if="sub.pending_plan_id" class="callout" data-tone="info"><div class="callout-body"><strong>Changing to {{ sub.pending_plan_name }} on {{ dateOnly(sub.current_period_end) }}</strong>
          <span>You keep {{ sub.plan_name }} until then. No charge or refund for the change.</span>
          <div class="callout-actions"><button type="button" class="btn btn-secondary btn-sm" @click="keepPlan(sub)">Keep {{ sub.plan_name }}</button></div></div></div>
        <p v-if="sub.cancel_at_period_end" class="callout" data-tone="neutral">Cancellation is scheduled. You keep access until the end of the period you paid for.</p>
        <p v-if="sub.status === 'past_due'" class="callout" data-tone="warning">The last renewal payment failed. Update your payment method in the Stripe portal to keep access.</p>
      </article>
      <p class="subtle-text">Change your payment method or cancel in the secure Stripe portal. Cancelling keeps access until the end of the paid period. <a href="/user/docs/en/payments.html#manage-subscription">Subscription help <ExternalLink :size="12" aria-hidden="true" style="display:inline" /></a></p>
    </div>
  </StateView>
  <UiModal :open="!!changing" :title="'Change ' + (changing?.plan_name ?? '')" description="Choose your new plan. Your 5-hour and weekly windows keep their reset times." @close="!busy && (changing = null)">
    <template v-if="changing">
      <div class="choice-grid" role="radiogroup" aria-label="New plan">
        <label v-for="option in changing.change_options" :key="option.plan_id" class="choice-card" :data-selected="choice === option.plan_id">
          <input v-model="choice" type="radio" name="new-plan" :value="option.plan_id">
          <span style="display:grid;gap:3px"><strong>{{ option.name }} · {{ money(option.unit_amount, option.currency) }} per {{ option.interval }}</strong>
            <small v-if="option.entitlement.storage_bytes">{{ bytes(option.entitlement.storage_bytes) }} of storage. </small>
            <small><component :is="option.direction === 'upgrade' ? ArrowUpRight : ArrowDownRight" :size="12" aria-hidden="true" style="display:inline" />
              {{ option.direction === 'upgrade' ? 'Upgrade: starts now. Stripe charges the difference for the rest of this period.' : 'Downgrade: starts on ' + dateOnly(changing.current_period_end) + '. You keep ' + changing.plan_name + ' until then; no refund.' }}</small></span>
        </label>
      </div>
      <p class="subtle-text" style="margin-top:12px">Upgrades start now with a pro-rated charge; downgrades start at your next renewal. <a href="/user/docs/en/payments.html#change-plan">Learn more</a></p>
      <p v-if="changeError" class="callout" data-tone="danger" role="alert">{ changeError }</p>
    </template>
    <template #footer>
      <button type="button" class="btn btn-secondary" :disabled="busy" @click="changing = null">Cancel</button>
      <button type="button" class="btn btn-primary" :disabled="busy || !selected" @click="confirmChange"><span v-if="busy" class="spinner" aria-hidden="true" />
        {{ !selected ? 'Choose a plan' : selected.direction === 'upgrade' ? 'Upgrade now' : 'Schedule the change' }}</button>
    </template>
  </UiModal>
</template>
