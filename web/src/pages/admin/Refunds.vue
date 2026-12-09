<script setup lang="ts">
import { verifyItsYou } from '../../lib/reauth';
import { useFieldErrors } from '../../lib/forms';
import { computed, onMounted, ref, watch } from 'vue';
import { Info, Plus, RotateCcw, ShieldAlert } from '@lucide/vue';
import { accountOrigin } from '../../lib/session';
import { dateTime, money, moneyExact, parseAmount } from '../../lib/format';
import { credits } from '../../lib/credits';
import { personName, personSub, resolvePeople } from '../../lib/people';
import { useResource } from '../../lib/resource';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiField from '../../components/ui/UiField.vue';
import EntityPicker, { type EntityOption } from '../../components/ui/EntityPicker.vue';

// Refunds go to Stripe through the existing refund command (idempotent operation ID, recent sign-in required).
// A submitted refund is "pending" until Stripe confirms it; partial refunds keep lifetime access, a cumulative full
// refund ends access granted by that order only.
type Refund = { refund_id: string; order_id: string; amount: number; currency: string; status: string; observed_at: number };
type Command = { operation_id: string; order_id: string; status: string; amount: number; created_at?: number };
type Order = { order_id: string; user_uuid: string; app_id: string; product_name: string | null; currency: string; unit_amount: number; payment_status: string; order_kind: string;
  refunded_amount: number; open_refund_requests: number; disputes: number; created_at: number; topup_credits?: number | null };
// AI credit top-ups are not refundable; refunding one needs this explicit override (sent with the request, recorded with the reason).
const overrideTopup = ref(false);
const refunds = useResource<{ items: Refund[] }>(() => '/v1/admin/refunds');
const commands = ref<Command[]>([]);
const canRequest = ref(false);
const orders = ref<Order[]>([]);
const open = ref(false);
const orderId = ref<string | null>(null);
const mode = ref<'full' | 'partial'>('full');
const amountText = ref('');
const reason = ref('');
const confirmed = ref(false);
const errors = useFieldErrors();
const busy = ref(false);
const outcome = ref<{ tone: string; title: string; text: string } | null>(null);
let pending: { key: string; id: string } | undefined;

const order = computed(() => orders.value.find(item => item.order_id === orderId.value) ?? null);
const maxRefundable = computed(() => order.value ? order.value.unit_amount - order.value.refunded_amount : 0);
const amount = computed(() => mode.value === 'full' ? maxRefundable.value : parseAmount(amountText.value));
const leavesAccess = computed(() => !!order.value && amount.value !== null && order.value.refunded_amount + amount.value < order.value.unit_amount);
const eligible = (item: Order) => item.payment_status !== 'paid' ? 'Not paid' : item.order_kind === 'subscription' ? 'Subscriptions are refunded in Stripe' : item.disputes ? 'Disputed' : item.open_refund_requests ? 'Refund already pending' : item.refunded_amount >= item.unit_amount ? 'Fully refunded' : true;
async function searchOrders(query: string) {
  const q = query.toLowerCase();
  return orders.value.filter(item => item.payment_status === 'paid').filter(item => !q || [item.order_id, item.product_name, item.app_id, personName(item.user_uuid), personSub(item.user_uuid)].some(v => v?.toLowerCase().includes(q)))
    .map<EntityOption>(item => { const verdict = eligible(item); return { id: item.order_id, label: `${item.product_name ?? item.app_id} · ${money(item.unit_amount, item.currency)}`, sub: `${personName(item.user_uuid)} · ${dateTime(item.created_at)}`, meta: item.refunded_amount ? money(item.refunded_amount, item.currency) + ' refunded' : undefined, disabled: verdict !== true, disabledReason: verdict === true ? undefined : verdict }; });
}
watch([orderId, mode], () => { errors.value = {}; outcome.value = null; if (mode.value === 'full') amountText.value = ''; });
async function load() {
  await refunds.load();
  const [requests, orderList] = await Promise.all([
    fetch('/v1/admin/refund-requests', { credentials: 'same-origin', signal: AbortSignal.timeout(8000) }).then(r => r.ok ? r.json() : null).catch(() => null),
    fetch('/v1/admin/orders?payment_status=paid', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).catch(() => null),
  ]);
  commands.value = Array.isArray(requests?.items) ? requests.items : [];
  canRequest.value = requests?.can_request === true;
  orders.value = orderList?.items ?? [];
  resolvePeople(orders.value.map(item => item.user_uuid));
}
function start(id: string | null = null) { orderId.value = id; mode.value = 'full'; amountText.value = ''; reason.value = ''; confirmed.value = false; errors.value = {}; outcome.value = null; open.value = true; }
async function submit() {
  const e: Record<string, string> = {};
  if (!order.value) e.order = 'Choose the order to refund.';
  else if (eligible(order.value) !== true) e.order = String(eligible(order.value));
  if (mode.value === 'partial' && (amount.value === null || amount.value < 1)) e.amount = 'Enter an amount such as 50 or 50.25.';
  else if (amount.value !== null && amount.value > maxRefundable.value) e.amount = `You can refund at most ${order.value ? moneyExact(maxRefundable.value, order.value.currency) : ''}.`;
  if (reason.value.trim().length < 4) e.reason = 'Enter at least 4 characters explaining why.';
  if (!confirmed.value) e.confirm = 'Confirm the amount and destination.';
  errors.value = e;
  if (Object.keys(e).length || !order.value || amount.value === null) return;
  if (order.value.topup_credits && !overrideTopup.value) { errors.value = { ...errors.value, override: 'Tick the override to refund a top-up.' }; return; }
  const input = { order_id: order.value.order_id, amount: amount.value, reason: reason.value.trim(), confirm: true, ...(order.value.topup_credits ? { override_non_refundable: true } : {}) };
  const key = JSON.stringify(input);
  if (pending?.key !== key) pending = { key, id: crypto.randomUUID() };
  busy.value = true; outcome.value = null;
  try {
    const response = await fetch('/v1/admin/refund-requests', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'idempotency-key': pending.id },
      body: JSON.stringify({ ...input, operation_id: pending.id }), signal: AbortSignal.timeout(25000) });
    const body = await response.json().catch(() => ({}));
    if (response.ok) {
      toast(response.status === 202 ? 'Refund submitted. Waiting for Stripe to confirm it.' : 'Refund recorded by Stripe.', response.status === 202 ? 'info' : 'success');
      open.value = false; pending = undefined;
      await load();
    } else if (body.code === 'recent_login_required') {
      // Verify in Aryuki Account, then submit again with the same operation ID (it cannot refund twice).
      busy.value = false;
      if (await verifyItsYou()) return submit();
      outcome.value = { tone: 'warning', title: 'Verify it’s you to continue', text: 'Refunds need a recent sign-in. Choose Submit again and verify it’s you; your entries are kept on this page.' };
    } else if (body.code === 'topup_not_refundable') {
      outcome.value = { tone: 'danger', title: 'Refund not accepted', text: 'Top-ups are not refundable. Tick the override to refund this one on purpose.' };
    } else if (response.status === 409) {
      outcome.value = { tone: 'danger', title: 'Refund not accepted', text: 'This order has a pending refund or a dispute, or the amount exceeds what can still be refunded. Reload and check the order.' };
    } else outcome.value = { tone: 'danger', title: 'Refund not accepted', text: 'Check the order, amount and your permissions, then try again.' };
  } catch {
    outcome.value = { tone: 'warning', title: 'Connection interrupted — result unknown', text: 'The refund may or may not have reached Stripe. Retry with the same order, amount and reason: it uses the same operation and cannot refund twice.' };
  } finally { busy.value = false; }
}
const dirty = computed(() => open.value && (!!orderId.value || !!reason.value || !!amountText.value));
onMounted(async () => { await load(); const wanted = new URLSearchParams(location.search).get('order'); if (wanted) start(wanted); });
</script>

<template>
  <PageHeader title="Refunds" description="Refunds issued to Stripe and their confirmed status. Refunds are made in HKD to the original payment method.">
    <button v-if="canRequest" type="button" class="btn btn-primary" @click="start()"><Plus :size="16" aria-hidden="true" />Issue a refund</button>
  </PageHeader>
  <section v-if="commands.some(c => c.status !== 'confirmed')" class="panel">
    <div class="panel-head"><div><h2>Waiting for Stripe</h2><p>Submitted refunds that Stripe hasn’t confirmed yet. Don’t refund these orders again.</p></div></div>
    <div class="table-wrap flush"><table class="table"><thead><tr><th>Order</th><th class="num">Amount</th><th>Status</th></tr></thead>
      <tbody><tr v-for="command in commands.filter(c => c.status !== 'confirmed')" :key="command.operation_id"><td class="mono">{{ command.order_id }}</td><td class="num">{{ money(command.amount, 'hkd') }}</td><td><StatusBadge :status="command.status" /></td></tr></tbody></table></div>
  </section>
  <StateView :state="refunds.state.value" :error="refunds.error.value" :has-data="!!refunds.data.value" label="refunds" @retry="load">
    <EmptyState v-if="!refunds.data.value?.items.length" :icon="RotateCcw" title="No refunds yet" description="Confirmed and pending Stripe refunds for Billing orders appear here." />
    <div v-else class="table-wrap"><table class="table">
      <thead><tr><th>Order</th><th>Customer</th><th class="num">Amount</th><th>Status</th><th>Stripe time</th></tr></thead>
      <tbody><tr v-for="refund in refunds.data.value.items" :key="refund.refund_id">
        <td><a :href="'/dash/orders?order=' + encodeURIComponent(refund.order_id)">{{ orders.find(o => o.order_id === refund.order_id)?.product_name ?? refund.order_id.slice(0, 8) + '…' }}</a><div class="subtle-text mono" style="font-size:11px">{{ refund.refund_id }}</div></td>
        <td>{{ personName(orders.find(o => o.order_id === refund.order_id)?.user_uuid) }}</td>
        <td class="num">{{ money(refund.amount, refund.currency) }}</td><td><StatusBadge :status="refund.status" /></td>
        <td class="nowrap subtle-text">{{ dateTime(refund.observed_at) }}</td>
      </tr></tbody></table></div>
  </StateView>

  <UiDrawer :open="open" title="Issue a refund" description="Choose a paid order, decide the amount, review the effect on access, then submit to Stripe." :dirty="dirty" :busy="busy" @close="open = false">
    <UiField label="Order" hint="Search by item, customer or order number. Only paid one-time orders can be refunded here." required :error="errors.order" v-slot="{ id, describedby, invalid }">
      <EntityPicker v-model="orderId" :search="searchOrders" placeholder="Search paid orders" :input-id="id" :describedby="describedby" :invalid="invalid" empty-text="No paid orders match." />
    </UiField>
    <template v-if="order">
      <div class="subtle-box">
        <div class="kv-row"><span>Customer</span><span>{{ personName(order.user_uuid) }}</span></div>
        <div class="kv-row"><span>Item</span><span>{{ order.product_name ?? order.app_id }}</span></div>
        <div class="kv-row"><span>Original payment</span><strong class="tabular">{{ moneyExact(order.unit_amount, order.currency) }}</strong></div>
        <div class="kv-row"><span>Already refunded</span><span class="tabular">{{ moneyExact(order.refunded_amount, order.currency) }}</span></div>
        <div class="kv-row"><span>Maximum refundable</span><strong class="tabular">{{ moneyExact(maxRefundable, order.currency) }}</strong></div>
      </div>
      <fieldset class="stack-sm"><legend class="sr-only">Refund type</legend>
        <div class="option-grid">
          <label class="option-card check"><input v-model="mode" type="radio" value="full"><span class="check-copy"><strong>Refund the rest</strong><small>{{ moneyExact(maxRefundable, order.currency) }} — {{ order.topup_credits ? 'withdraws the unused credits' : 'ends access from this order' }}</small></span></label>
          <label class="option-card check"><input v-model="mode" type="radio" value="partial"><span class="check-copy"><strong>Partial refund</strong><small>Choose an amount — {{ order.topup_credits ? 'the credits are kept' : 'lifetime access is kept' }}</small></span></label>
        </div>
      </fieldset>
      <UiField v-if="mode === 'partial'" :label="'Amount (' + order.currency.toUpperCase() + ')'" :hint="'Up to ' + moneyExact(maxRefundable, order.currency) + '. Use a dot for cents, for example 50.25.'" required :error="errors.amount" v-slot="{ id, describedby, invalid }">
        <div class="input-affix" style="max-width:14rem"><span class="affix">{{ order.currency.toUpperCase() }}</span><input :id="id" v-model="amountText" class="input" inputmode="decimal" autocomplete="off" :aria-describedby="describedby" :aria-invalid="invalid"></div>
      </UiField>
      <template v-if="order.topup_credits">
        <div class="callout" data-tone="warning"><Info :size="18" aria-hidden="true" /><div class="callout-body"><strong>AI credit top-up · {{ credits(order.topup_credits) }} credits</strong>
          <span>Top-ups are generally not refundable. A full refund withdraws whatever is left of these credits; credits already used stay used. A partial refund leaves the credits in place.</span></div></div>
        <label class="check"><input v-model="overrideTopup" type="checkbox" :aria-invalid="!!errors.override"><span class="check-copy"><span>Override the non-refundable rule for this top-up</span><small v-if="errors.override" style="color:var(--danger)">{{ errors.override }}</small></span></label>
      </template>
      <div v-else class="callout" :data-tone="leavesAccess ? 'success' : 'warning'"><Info :size="18" aria-hidden="true" /><div class="callout-body"><strong>Effect on access</strong>
        <span v-if="amount === null">Enter an amount to see the effect.</span>
        <span v-else-if="leavesAccess">Refund {{ moneyExact(amount, order.currency) }}. The customer keeps lifetime access to {{ order.product_name ?? order.app_id }}.</span>
        <span v-else>Refund {{ moneyExact(amount, order.currency) }}. Once Stripe confirms, access granted by this order ends. Access from other orders or gifts is not affected.</span></div></div>
    </template>
    <UiField label="Audit reason" hint="Example: “Charged twice, ticket 4821”. At least 4 characters." required :error="errors.reason" v-slot="{ id, describedby, invalid }">
      <textarea :id="id" v-model="reason" data-suggest="Refund requested by the customer" class="textarea" rows="2" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid" />
    </UiField>
    <label class="check"><input v-model="confirmed" type="checkbox" :aria-invalid="!!errors.confirm"><span class="check-copy"><span>I confirm this amount goes back to the customer’s original payment method.</span><small v-if="errors.confirm" style="color:var(--danger)">{{ errors.confirm }}</small></span></label>
    <div v-if="outcome" class="callout" :data-tone="outcome.tone" role="alert"><ShieldAlert :size="18" aria-hidden="true" /><div class="callout-body"><strong>{{ outcome.title }}</strong><span>{{ outcome.text }}</span>
      <div v-if="outcome.title.startsWith('Sign in')" class="callout-actions"><a class="btn btn-secondary btn-sm" :href="accountOrigin + '/login'" target="_blank" rel="noopener">Open sign-in in a new tab</a></div></div></div>
    <template #footer>
      <span class="foot-note">Requires a sign-in from the last 5 minutes</span>
      <button type="button" class="btn btn-secondary" :disabled="busy" @click="open = false">Cancel</button>
      <button type="button" class="btn btn-danger" :disabled="busy" @click="submit"><span v-if="busy" class="spinner" aria-hidden="true" />{{ amount && order ? 'Refund ' + moneyExact(amount, order.currency) : 'Refund' }}</button>
    </template>
  </UiDrawer>
</template>
