<script setup lang="ts">
import { askReason } from '../lib/confirm';
import { computed, ref } from 'vue';
import { Search } from '@lucide/vue';
import { adminGet, adminSend, commandKey, describeError, formatAmount, formatBytes, formatEpoch, formatIso, resetKindLabels } from '../lib/admin-api';

type Window = { remaining_percent: number; resets_at: string | null };
type Summary = {
  user_uuid: string;
  usage: { session: Window; weekly: Window; extra_credits: { available: number | string }; reset_cards?: { available: number };
    storage?: { used_bytes: number; limit_bytes: number } } | null;
  entitlements: Array<{ entitlement_id: string; app_id: string; source: string; permanent: number; valid_until: number | null; revoked_at: number | null }>;
  orders: Array<{ order_id: string; app_id: string; currency: string; unit_amount: number; payment_status: string; fulfillment_status: string; created_at: number }>;
  gifts: Array<{ gift_id: string; source: string; state: string; reason: string; created_at: number }>;
  reset_cards: Array<{ card_id: string; kind: string; state: string; expires_at: number | null; issued_at: number }>;
  meter_ledger: Array<{ app_id: string; meter_code: string; operation: string; quantity: number; occurred_at: number }>;
  storage_grants: Array<{ grant_id: string; bytes: number; expires_at: number | null; revoked_at: number | null }>;
};

const props = defineProps<{ canWrite: boolean }>();
const query = ref(new URLSearchParams(location.search).get('user') ?? '');
const summary = ref<Summary | null>(null);
const loading = ref(false);
const error = ref('');
const notice = ref('');
const busy = ref(false);
const resetKind = ref('session');
const cardKind = ref('session');
const cardCount = ref(1);
const reason = ref('');
const validId = computed(() => /^[A-Za-z0-9_-]{1,100}$/.test(query.value.trim()) && query.value.trim() !== 'admin');

async function load() {
  if (!validId.value) { error.value = 'Enter a valid AuthCenter user ID.'; return; }
  loading.value = true;
  error.value = '';
  notice.value = '';
  const result = await adminGet<Summary>('/v1/admin/users/' + encodeURIComponent(query.value.trim()));
  loading.value = false;
  if (!result.ok) { summary.value = null; error.value = describeError(result.code); return; }
  summary.value = result.data;
  history.replaceState(null, '', '/dash/users?user=' + encodeURIComponent(result.data.user_uuid));
}

async function act(kind: 'reset' | 'cards') {
  if (!summary.value) return;
  busy.value = true;
  notice.value = '';
  const path = `/v1/admin/users/${encodeURIComponent(summary.value.user_uuid)}/${kind === 'reset' ? 'reset' : 'reset-cards'}`;
  const body = kind === 'reset'
    ? { reset_kind: resetKind.value, reason: reason.value, command_key: commandKey('reset') }
    : { reset_kind: cardKind.value, count: cardCount.value, reason: reason.value, command_key: commandKey('cards') };
  const result = await adminSend<{ state: string; components: Array<{ state: string }> }>(path, 'POST', body);
  busy.value = false;
  if (!result.ok) { notice.value = describeError(result.code); return; }
  const outcome = result.data.components?.[0]?.state;
  notice.value = kind === 'reset'
    ? (outcome === 'no_op' ? 'No usage to reset. The request was recorded without changes.' : 'Reset applied.')
    : `${cardCount.value} reset card${cardCount.value === 1 ? '' : 's'} issued.`;
  reason.value = '';
  await load();
}

async function revoke(cardId: string) {
  if (!summary.value) return;
  const why = await askReason('The card can no longer be used. This cannot be undone.', { title: 'Revoke this reset card?', confirmLabel: 'Revoke card', tone: 'danger' });
  if (!why) return;
  const result = await adminSend(`/v1/admin/users/${encodeURIComponent(summary.value.user_uuid)}/reset-cards/revoke`, 'POST', { card_id: cardId, reason: why });
  notice.value = result.ok ? 'Reset card revoked.' : describeError(result.code);
  await load();
}

const percent = (window?: Window) => window ? `${window.remaining_percent}% remaining` : '—';
if (query.value) void load();
</script>

<template>
  <section class="section-stack" aria-labelledby="users-heading">
    <div class="ui-card section-stack">
      <h2 id="users-heading">Find a user</h2>
      <p class="muted">Look up a Billing account by its AuthCenter user ID to review entitlements, usage, orders and gifts.</p>
      <form class="inline-form" @submit.prevent="load">
        <label class="grow">User ID <input v-model="query" class="ui-input" required maxlength="100" autocomplete="off" spellcheck="false"></label>
        <button class="ui-button-primary" type="submit" :disabled="loading"><Search :size="16" aria-hidden="true"/> {{ loading ? 'Loading…' : 'Look up' }}</button>
      </form>
      <p v-if="error" role="alert" class="form-error">{{ error }}</p>
    </div>

    <template v-if="summary">
      <div class="admin-grid">
        <article class="ui-card section-stack">
          <h3>Usage</h3>
          <dl v-if="summary.usage" class="kv">
            <div><dt>5-hour window</dt><dd>{{ percent(summary.usage.session) }}<small v-if="summary.usage.session.resets_at"> · resets {{ formatIso(summary.usage.session.resets_at) }}</small></dd></div>
            <div><dt>Weekly window</dt><dd>{{ percent(summary.usage.weekly) }}<small v-if="summary.usage.weekly.resets_at"> · resets {{ formatIso(summary.usage.weekly.resets_at) }}</small></dd></div>
            <div><dt>Extra AI Credits</dt><dd>{{ summary.usage.extra_credits.available }}</dd></div>
            <div><dt>Reset cards available</dt><dd>{{ summary.usage.reset_cards?.available ?? 0 }}</dd></div>
            <div v-if="summary.usage.storage"><dt>Storage</dt><dd>{{ formatBytes(summary.usage.storage.used_bytes) }} of {{ formatBytes(summary.usage.storage.limit_bytes) }}</dd></div>
          </dl>
          <p v-else class="muted">Usage is temporarily unavailable.</p>
        </article>

        <article v-if="props.canWrite" class="ui-card section-stack">
          <h3>Resets and reset cards</h3>
          <label>Audit reason <input v-model="reason" class="ui-input" minlength="3" maxlength="300" placeholder="Why is this needed?"></label>
          <div class="inline-form">
            <label class="grow">Reset now
              <select v-model="resetKind" class="ui-input"><option v-for="(label, key) in resetKindLabels" :key="key" :value="key">{{ label }}</option></select>
            </label>
            <button class="ui-button-secondary" type="button" :disabled="busy || reason.trim().length < 3" @click="act('reset')">Apply reset</button>
          </div>
          <div class="inline-form">
            <label class="grow">Issue cards
              <select v-model="cardKind" class="ui-input"><option v-for="(label, key) in resetKindLabels" :key="key" :value="key">{{ label }}</option></select>
            </label>
            <label>Count <input v-model.number="cardCount" class="ui-input narrow" type="number" min="1" max="50"></label>
            <button class="ui-button-secondary" type="button" :disabled="busy || reason.trim().length < 3" @click="act('cards')">Issue</button>
          </div>
          <p v-if="notice" role="status">{{ notice }}</p>
          <a class="ui-button-ghost" :href="'/dash/gifts?user=' + encodeURIComponent(summary.user_uuid)">Send a composite gift</a>
        </article>
      </div>

      <article class="ui-card section-stack">
        <h3>App entitlements</h3>
        <div v-if="summary.entitlements.length" class="table-wrap" tabindex="0">
          <table class="data-table"><thead><tr><th>App</th><th>Source</th><th>Type</th><th>Status</th></tr></thead>
            <tbody><tr v-for="item in summary.entitlements" :key="item.entitlement_id">
              <td>{{ item.app_id }}</td><td>{{ item.source.replaceAll('_', ' ') }}</td>
              <td>{{ item.permanent ? 'Lifetime' : item.valid_until ? 'Until ' + formatEpoch(item.valid_until) : 'Invitation' }}</td>
              <td><span class="status-pill" :class="item.revoked_at ? 'status-pill--danger' : 'status-pill--success'">{{ item.revoked_at ? 'Revoked' : 'Active' }}</span></td>
            </tr></tbody></table>
        </div>
        <p v-else class="muted">No commercial entitlements. Free Apps are available without one.</p>
      </article>

      <article class="ui-card section-stack">
        <h3>Reset cards</h3>
        <div v-if="summary.reset_cards.length" class="table-wrap" tabindex="0">
          <table class="data-table"><thead><tr><th>Type</th><th>Status</th><th>Issued</th><th>Expires</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
            <tbody><tr v-for="card in summary.reset_cards" :key="card.card_id">
              <td>{{ resetKindLabels[card.kind] }}</td><td>{{ card.state }}</td><td>{{ formatEpoch(card.issued_at) }}</td><td>{{ formatEpoch(card.expires_at) }}</td>
              <td><button v-if="props.canWrite && card.state === 'available'" class="ui-button-ghost" type="button" @click="revoke(card.card_id)">Revoke</button></td>
            </tr></tbody></table>
        </div>
        <p v-else class="muted">No reset cards.</p>
      </article>

      <div class="admin-grid">
        <article class="ui-card section-stack">
          <h3>Orders</h3>
          <ul v-if="summary.orders.length" class="plain-list">
            <li v-for="order in summary.orders" :key="order.order_id"><strong>{{ order.app_id }}</strong> · {{ formatAmount(order.unit_amount, order.currency) }} · {{ order.payment_status }} / {{ order.fulfillment_status }} · {{ formatEpoch(order.created_at) }}</li>
          </ul>
          <p v-else class="muted">No orders.</p>
        </article>
        <article class="ui-card section-stack">
          <h3>Gifts</h3>
          <ul v-if="summary.gifts.length" class="plain-list">
            <li v-for="gift in summary.gifts" :key="gift.gift_id">{{ formatEpoch(gift.created_at) }} · {{ gift.reason }} · <span class="status-pill" :class="gift.state === 'fulfilled' ? 'status-pill--success' : 'status-pill--warning'">{{ gift.state.replace('_', ' ') }}</span></li>
          </ul>
          <p v-else class="muted">No gifts.</p>
        </article>
        <article class="ui-card section-stack">
          <h3>Storage grants</h3>
          <ul v-if="summary.storage_grants.length" class="plain-list">
            <li v-for="grant in summary.storage_grants" :key="grant.grant_id">{{ formatBytes(grant.bytes) }} · {{ grant.expires_at ? 'until ' + formatEpoch(grant.expires_at) : 'no expiry' }}{{ grant.revoked_at ? ' · revoked' : '' }}</li>
          </ul>
          <p v-else class="muted">No storage grants.</p>
        </article>
        <article class="ui-card section-stack">
          <h3>Meter activity</h3>
          <ul v-if="summary.meter_ledger.length" class="plain-list">
            <li v-for="(entry, index) in summary.meter_ledger" :key="index">{{ entry.app_id }} / {{ entry.meter_code }} · {{ entry.operation }} {{ entry.quantity }} · {{ formatEpoch(entry.occurred_at) }}</li>
          </ul>
          <p v-else class="muted">No meter activity.</p>
        </article>
      </div>
    </template>
  </section>
</template>
