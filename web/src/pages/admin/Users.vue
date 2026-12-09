<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Gift, RefreshCcw, Search, UserRound, Users } from '@lucide/vue';
import { adminGet, adminSend, commandKey, describeError } from '../../lib/admin-api';
import { askReason } from '../../lib/confirm';
import { hasScope } from '../../lib/session';
import { bytes, count, dateOnly, dateTime, money, relative, resetKindHelp, resetKindLabels } from '../../lib/format';
import { credits } from '../../lib/credits';
import { people, personName, resolvePeople, type Person } from '../../lib/people';
import { loadApps, appName, type AdminApp } from '../../lib/admin-data';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiField from '../../components/ui/UiField.vue';
import UiSelect from '../../components/ui/UiSelect.vue';
import CopyText from '../../components/ui/CopyText.vue';

// Customer lookup through the authorized AuthCenter directory. Selecting a person opens their Billing record.
type Window = { remaining_percent: number; resets_at: string | null; included?: boolean };
type Summary = {
  user_uuid: string;
  usage: { session: Window; weekly: Window; extra_credits: { available: number | string }; reset_cards?: { available: number }; storage?: { used_bytes: number; limit_bytes: number } } | null;
  ai_allowance?: { version: number; session_units: number; weekly_units: number; source_plan_id: string | null; valid_until: number | null; state: 'applied' | 'pending' | 'conflict'; detail: { reason?: string; last_error?: string; plans?: Array<{ plan_id: string }> }; applied_at: number | null } | null;
  entitlements: Array<{ entitlement_id: string; app_id: string; source: string; permanent: number; valid_until: number | null; revoked_at: number | null }>;
  orders: Array<{ order_id: string; app_id: string; currency: string; unit_amount: number; payment_status: string; fulfillment_status: string; created_at: number }>;
  gifts: Array<{ gift_id: string; source: string; state: string; reason: string; created_at: number }>;
  reset_cards: Array<{ card_id: string; kind: string; state: string; expires_at: number | null; issued_at: number }>;
  meter_ledger: Array<{ app_id: string; meter_code: string; operation: string; quantity: number; occurred_at: number }>;
  storage_grants: Array<{ grant_id: string; bytes: number; expires_at: number | null; revoked_at: number | null }>;
};
const query = ref('');
const results = ref<Person[] | null>(null);
const searching = ref(false);
const searchError = ref('');
const recent = ref<Array<{ uuid: string; last: number }>>([]);
const selected = ref<string | null>(new URLSearchParams(location.search).get('user'));
const summary = ref<Summary | null>(null);
const loadingSummary = ref(false);
const summaryError = ref('');
const tab = ref<'overview' | 'orders' | 'gifts' | 'cards' | 'resources'>('overview');
const apps = ref<AdminApp[]>([]);
const action = ref<'' | 'reset' | 'cards'>('');
const form = ref({ kind: 'session', count: 1, reason: '' });
const formError = ref('');
const busy = ref(false);
const canWrite = computed(() => hasScope('grants:write'));
let searchTimer = 0; let searchController: AbortController | null = null;

watch(query, value => {
  window.clearTimeout(searchTimer);
  if (value.trim().length < 2) { results.value = null; searchError.value = ''; return; }
  searchTimer = window.setTimeout(search, 250);
});
async function search() {
  searchController?.abort();
  searchController = new AbortController();
  searching.value = true; searchError.value = '';
  try {
    const response = await fetch('/v1/admin/directory?q=' + encodeURIComponent(query.value.trim()), { credentials: 'same-origin', signal: searchController.signal });
    const body = await response.json();
    if (!response.ok) throw new Error(describeError(body.code));
    results.value = body.items;
    for (const person of body.items as Person[]) people.set(person.uuid, person);
  } catch (error) { if (!(error instanceof DOMException)) { searchError.value = (error as Error).message; results.value = []; } }
  finally { searching.value = false; }
}
async function open(uuid: string) {
  selected.value = uuid; tab.value = 'overview'; summary.value = null; summaryError.value = '';
  history.replaceState(null, '', '/dash/users?user=' + encodeURIComponent(uuid));
  resolvePeople([uuid]);
  loadingSummary.value = true;
  const result = await adminGet<Summary>('/v1/admin/users/' + encodeURIComponent(uuid));
  loadingSummary.value = false;
  if (selected.value !== uuid) return;
  if (!result.ok) { summaryError.value = describeError(result.code); return; }
  summary.value = result.data;
}
function close() { selected.value = null; summary.value = null; history.replaceState(null, '', '/dash/users'); }
async function submit() {
  if (!summary.value || busy.value) return;
  formError.value = '';
  if (form.value.reason.trim().length < 3) { formError.value = 'Enter an audit reason of at least 3 characters.'; return; }
  if (action.value === 'cards' && !(form.value.count >= 1 && form.value.count <= 50)) { formError.value = 'Issue between 1 and 50 cards.'; return; }
  busy.value = true;
  const uuid = summary.value.user_uuid;
  const path = `/v1/admin/users/${encodeURIComponent(uuid)}/${action.value === 'reset' ? 'reset' : 'reset-cards'}`;
  const body = action.value === 'reset' ? { reset_kind: form.value.kind, reason: form.value.reason, command_key: commandKey('reset') }
    : { reset_kind: form.value.kind, count: form.value.count, reason: form.value.reason, command_key: commandKey('cards') };
  const result = await adminSend<{ components: Array<{ state: string }> }>(path, 'POST', body);
  busy.value = false;
  if (!result.ok) { formError.value = describeError(result.code); return; }
  const outcome = result.data.components?.[0]?.state;
  toast(action.value === 'reset' ? (outcome === 'no_op' ? 'Nothing to reset — no usage was recorded. The request was logged.' : 'Usage reset applied.') : `${form.value.count} reset card${form.value.count === 1 ? '' : 's'} issued.`);
  action.value = ''; form.value = { kind: 'session', count: 1, reason: '' };
  await open(uuid);
}
async function revoke(cardId: string) {
  if (!summary.value) return;
  const reason = await askReason('The card can no longer be used. This cannot be undone.', { title: 'Revoke this reset card?', confirmLabel: 'Revoke card', tone: 'danger', suggestion: 'Reset card issued by mistake' });
  if (!reason) return;
  const result = await adminSend(`/v1/admin/users/${encodeURIComponent(summary.value.user_uuid)}/reset-cards/revoke`, 'POST', { card_id: cardId, reason });
  if (result.ok) toast('Reset card revoked.'); else toast(describeError(result.code), 'error');
  await open(summary.value.user_uuid);
}
const person = computed(() => selected.value ? people.get(selected.value) ?? null : null);
const sources: Record<string, string> = { stripe_lifetime: 'Lifetime purchase', stripe_subscription: 'Subscription', admin_gift: 'Gift', registration_gift: 'Registration gift', legacy_import: 'Imported purchase' };
const kindOptions = Object.entries(resetKindLabels).map(([value, label]) => ({ value, label, hint: resetKindHelp[value] }));
onMounted(async () => {
  loadApps().then(list => { apps.value = list; }).catch(() => null);
  const orders = await adminGet<{ items: Array<{ user_uuid: string; created_at: number }> }>('/v1/admin/orders');
  if (orders.ok) {
    const seen = new Map<string, number>();
    for (const order of orders.data.items) if (!seen.has(order.user_uuid)) seen.set(order.user_uuid, order.created_at);
    recent.value = [...seen].slice(0, 12).map(([uuid, last]) => ({ uuid, last }));
    resolvePeople(recent.value.map(item => item.uuid));
  }
  if (selected.value) await open(selected.value);
});
</script>

<template>
  <PageHeader title="Users" description="Find a customer by name, email or user ID to see their Apps, usage, orders and gifts." />
  <div class="toolbar">
    <label class="search" style="max-width:36rem"><span class="sr-only">Search people</span><Search :size="16" aria-hidden="true" />
      <input v-model="query" class="input" type="search" placeholder="Search by name, email, username or paste a user ID" autocomplete="off" spellcheck="false"></label>
    <span v-if="searching" class="loading-row" style="padding:0"><span class="spinner" aria-hidden="true" /> Searching…</span>
  </div>

  <section v-if="results !== null" class="panel" aria-live="polite">
    <div class="panel-head"><h2>Search results</h2><span class="subtle-text">{{ results.length }} {{ results.length === 1 ? 'person' : 'people' }}{{ results.length === 20 ? ' (first 20 — refine your search)' : '' }}</span></div>
    <p v-if="searchError" class="panel-body field-error" role="alert">{{ searchError }}</p>
    <EmptyState v-else-if="!results.length" :icon="UserRound" title="No people match" description="Try the full email address, or paste the exact user ID from AuthCenter." />
    <div v-else class="table-wrap flush"><table class="table"><thead><tr><th>Name</th><th>Email</th><th>Username</th><th>Status</th><th>Joined</th></tr></thead>
      <tbody><tr v-for="row in results" :key="row.uuid" :class="{ 'is-selected': selected === row.uuid }">
        <td><button type="button" class="row-button" @click="open(row.uuid)"><span>{{ row.display_name }}</span><span class="subtle-text mono" style="font-size:11px">{{ row.uuid }}</span></button></td>
        <td class="truncate" style="max-width:18rem">{{ row.email ?? '—' }}</td><td>@{{ row.username }}</td><td><StatusBadge :status="row.status" /></td><td class="subtle-text nowrap">{{ dateOnly(row.created_at) }}</td>
      </tr></tbody></table></div>
  </section>

  <section v-else class="panel">
    <div class="panel-head"><div><h2>Recent customers</h2><p>People with the most recent orders</p></div></div>
    <EmptyState v-if="!recent.length" :icon="Users" title="No recent customers" description="Search above to find anyone with an Aryuki account." />
    <div v-else class="table-wrap flush"><table class="table"><thead><tr><th>Name</th><th>Email</th><th>Last order</th></tr></thead>
      <tbody><tr v-for="row in recent" :key="row.uuid"><td><button type="button" class="row-button" @click="open(row.uuid)"><span>{{ personName(row.uuid) }}</span></button></td><td>{{ people.get(row.uuid)?.email ?? '—' }}</td><td class="subtle-text">{{ relative(row.last) }}</td></tr></tbody></table></div>
  </section>

  <UiDrawer :open="!!selected" size="lg" :title="person?.display_name ?? 'Customer'" :description="person ? [person.email, '@' + person.username].filter(Boolean).join(' · ') : 'Loading…'" @close="close">
    <template #steps>
      <nav class="tabs" role="tablist" style="padding:0 24px" aria-label="Customer record">
        <button v-for="[id, label] in [['overview', 'Overview'], ['orders', 'Orders'], ['gifts', 'Gifts'], ['cards', 'Reset cards'], ['resources', 'Resources']]" :key="id" type="button" class="tab" role="tab" :aria-selected="tab === id" @click="tab = id as typeof tab">{{ label }}</button>
      </nav>
    </template>
    <div v-if="loadingSummary" class="stack-sm" role="status" aria-label="Loading customer"><span v-for="n in 4" :key="n" class="skeleton" style="height:48px" /></div>
    <p v-else-if="summaryError" class="callout" data-tone="danger" role="alert">{{ summaryError }}</p>
    <template v-else-if="summary">
      <template v-if="tab === 'overview'">
        <div class="kv-row"><span>User ID</span><CopyText :value="summary.user_uuid" label="Copy user ID" /></div>
        <div v-if="summary.usage" class="metrics-row" style="grid-template-columns:repeat(auto-fit,minmax(9rem,1fr))">
          <div class="metric"><span class="metric-label">5-hour window</span><span class="metric-value" style="font-size:var(--text-lg)">{{ summary.usage.session.included === false ? 'Not included' : summary.usage.session.remaining_percent + '% left' }}</span></div>
          <div class="metric"><span class="metric-label">Weekly window</span><span class="metric-value" style="font-size:var(--text-lg)">{{ summary.usage.weekly.included === false ? 'Not included' : summary.usage.weekly.remaining_percent + '% left' }}</span></div>
          <div class="metric"><span class="metric-label">Extra AI credits</span><span class="metric-value" style="font-size:var(--text-lg)">{{ credits(summary.usage.extra_credits.available) }}</span></div>
          <div class="metric"><span class="metric-label">Reset cards</span><span class="metric-value" style="font-size:var(--text-lg)">{{ summary.usage.reset_cards?.available ?? 0 }} available</span></div>
          <div v-if="summary.usage.storage" class="metric"><span class="metric-label">Storage</span><span class="metric-value" style="font-size:var(--text-lg)">{{ bytes(summary.usage.storage.used_bytes) }} / {{ bytes(summary.usage.storage.limit_bytes) }}</span></div>
        </div>
        <p v-else class="callout" data-tone="warning">Usage is temporarily unavailable for this customer.</p>
        <div v-if="summary.ai_allowance" class="subtle-box stack-sm">
          <div class="row-between"><strong>AI allowance assignment</strong><StatusBadge :status="summary.ai_allowance.state === 'conflict' ? 'review' : summary.ai_allowance.state" :label="summary.ai_allowance.state === 'conflict' ? 'Needs a decision' : summary.ai_allowance.state === 'pending' ? 'Waiting to apply' : 'Applied'" /></div>
          <div class="kv-row"><span>Allowance</span><span>{{ summary.ai_allowance.session_units || summary.ai_allowance.weekly_units ? `${count(summary.ai_allowance.session_units)} units per 5 hours · ${count(summary.ai_allowance.weekly_units)} per week` : 'None' }}</span></div>
          <div v-if="summary.ai_allowance.source_plan_id" class="kv-row"><span>From plan</span><span class="mono">{{ summary.ai_allowance.source_plan_id }}</span></div>
          <div v-if="summary.ai_allowance.valid_until" class="kv-row"><span>Until</span><span>{{ dateTime(summary.ai_allowance.valid_until) }}</span></div>
          <p v-if="summary.ai_allowance.state === 'conflict'" class="callout" data-tone="warning">This person has more than one subscription with an AI allowance ({{ (summary.ai_allowance.detail.plans ?? []).map(p => p.plan_id).join(', ') }}). Allowances are not added together; the previous allowance stays until one subscription ends or the plans are changed.</p>
          <p v-else-if="summary.ai_allowance.state === 'pending'" class="subtle-text">Will be applied by the next scheduled run{{ summary.ai_allowance.detail.last_error ? ` (last attempt: ${summary.ai_allowance.detail.last_error})` : '' }}.</p>
        </div>
        <h3 style="font-size:var(--text-md)">App access</h3>
        <p v-if="!summary.entitlements.length" class="muted">No paid or gifted access. Free Apps are available to everyone without an entitlement.</p>
        <div v-else class="table-wrap"><table class="table"><thead><tr><th>App</th><th>Source</th><th>Valid</th><th>Status</th></tr></thead>
          <tbody><tr v-for="item in summary.entitlements" :key="item.entitlement_id"><td>{{ appName(apps, item.app_id) }}</td><td>{{ sources[item.source] ?? item.source }}</td>
            <td>{{ item.permanent ? 'Permanent' : item.valid_until ? 'Until ' + dateOnly(item.valid_until) : 'Invitation' }}</td><td><StatusBadge :status="item.revoked_at ? 'revoked' : 'active'" /></td></tr></tbody></table></div>
      </template>
      <template v-else-if="tab === 'orders'">
        <p v-if="!summary.orders.length" class="muted">No orders.</p>
        <div v-else class="table-wrap"><table class="table"><thead><tr><th>Item</th><th class="num">Amount</th><th>Payment</th><th>Delivery</th><th>Date</th></tr></thead>
          <tbody><tr v-for="order in summary.orders" :key="order.order_id"><td><a :href="'/dash/orders?order=' + encodeURIComponent(order.order_id)">{{ appName(apps, order.app_id) }}</a></td><td class="num">{{ money(order.unit_amount, order.currency) }}</td>
            <td><StatusBadge :status="order.payment_status" /></td><td><StatusBadge :status="order.fulfillment_status" /></td><td class="nowrap subtle-text">{{ dateTime(order.created_at) }}</td></tr></tbody></table></div>
      </template>
      <template v-else-if="tab === 'gifts'">
        <p v-if="!summary.gifts.length" class="muted">No gifts.</p>
        <div v-else class="list"><div v-for="gift in summary.gifts" :key="gift.gift_id" class="list-row"><span class="list-row-main"><span>{{ gift.reason }}</span><span>{{ gift.source === 'registration_gift' ? 'Registration gift' : 'Administrator gift' }} · {{ dateTime(gift.created_at) }}</span></span><StatusBadge :status="gift.state" /></div></div>
      </template>
      <template v-else-if="tab === 'cards'">
        <p v-if="!summary.reset_cards.length" class="muted">No reset cards.</p>
        <div v-else class="table-wrap"><table class="table"><thead><tr><th>Type</th><th>Status</th><th>Issued</th><th>Expires</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody><tr v-for="card in summary.reset_cards" :key="card.card_id"><td>{{ resetKindLabels[card.kind] }}</td><td><StatusBadge :status="card.state" /></td><td class="nowrap">{{ dateOnly(card.issued_at) }}</td><td class="nowrap">{{ card.expires_at ? dateOnly(card.expires_at) : 'Never' }}</td>
            <td class="actions"><button v-if="canWrite && card.state === 'available'" type="button" class="btn btn-danger-ghost btn-sm" @click="revoke(card.card_id)">Revoke</button></td></tr></tbody></table></div>
      </template>
      <template v-else>
        <h3 style="font-size:var(--text-md)">Storage grants</h3>
        <p v-if="!summary.storage_grants.length" class="muted">No extra storage granted.</p>
        <div v-else class="list"><div v-for="grant in summary.storage_grants" :key="grant.grant_id" class="list-row"><span class="list-row-main"><span>{{ bytes(grant.bytes) }}</span><span>{{ grant.expires_at ? 'Until ' + dateOnly(grant.expires_at) : 'No expiry' }}</span></span><StatusBadge :status="grant.revoked_at ? 'revoked' : 'active'" /></div></div>
        <h3 style="font-size:var(--text-md)">Meter activity</h3>
        <p v-if="!summary.meter_ledger.length" class="muted">No meter activity.</p>
        <div v-else class="table-wrap"><table class="table"><thead><tr><th>App</th><th>Meter</th><th>Change</th><th>When</th></tr></thead>
          <tbody><tr v-for="(entry, index) in summary.meter_ledger" :key="index"><td>{{ appName(apps, entry.app_id) }}</td><td>{{ entry.meter_code }}</td><td>{{ entry.operation }} {{ count(entry.quantity) }}</td><td class="nowrap subtle-text">{{ dateTime(entry.occurred_at) }}</td></tr></tbody></table></div>
      </template>

      <section v-if="action" class="subtle-box stack" aria-label="Action">
        <h3 style="font-size:var(--text-md)">{{ action === 'reset' ? 'Reset usage now' : 'Issue reset cards' }}</h3>
        <UiField :label="action === 'reset' ? 'Window to reset' : 'Card type'" required v-slot="{ id }">
          <UiSelect :id="id" v-model="form.kind" :options="kindOptions" :label="action === 'reset' ? 'Window to reset' : 'Card type'" />
        </UiField>
        <UiField v-if="action === 'cards'" label="Number of cards" hint="1–50. Cards never expire unless you send them as part of a gift with an expiry." required v-slot="{ id, describedby }">
          <input :id="id" v-model.number="form.count" class="input" type="number" min="1" max="50" :aria-describedby="describedby" style="max-width:8rem">
        </UiField>
        <UiField label="Audit reason" hint="Recorded in the audit log. Example: “Outage on 3 Dec affected AI requests”." required :error="formError" v-slot="{ id, describedby, invalid }">
          <input :id="id" v-model="form.reason" :data-suggest="action === 'reset' ? 'Usage reset as a courtesy after a service issue' : 'Reset cards issued as a courtesy'" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid">
        </UiField>
        <p class="subtle-text">{{ action === 'reset' ? 'If the customer has no recorded usage, nothing changes and the request is logged as “no change”.' : 'The customer can use cards from their Reset cards page.' }} Extra AI credits are never affected.</p>
        <div class="row"><button type="button" class="btn btn-primary" :disabled="busy" @click="submit"><span v-if="busy" class="spinner" aria-hidden="true" />{{ action === 'reset' ? 'Apply reset' : 'Issue cards' }}</button><button type="button" class="btn btn-ghost" :disabled="busy" @click="action = ''">Cancel</button></div>
      </section>
    </template>
    <template #footer>
      <template v-if="summary && canWrite && !action">
        <a class="btn btn-secondary" :href="'/dash/gifts?user=' + encodeURIComponent(summary.user_uuid)"><Gift :size="15" aria-hidden="true" />Send a gift</a>
        <button type="button" class="btn btn-secondary" @click="action = 'cards'">Issue reset cards</button>
        <button type="button" class="btn btn-secondary" @click="action = 'reset'"><RefreshCcw :size="15" aria-hidden="true" />Reset usage</button>
      </template>
      <button type="button" class="btn btn-ghost" @click="close">Close</button>
    </template>
  </UiDrawer>
</template>
