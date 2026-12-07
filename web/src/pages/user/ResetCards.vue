<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { RefreshCcw } from '@lucide/vue';
import { adminSend } from '../../lib/admin-api';
import { askConfirm } from '../../lib/confirm';
import { useResource } from '../../lib/resource';
import { dateOnly, resetKindHelp, resetKindLabels } from '../../lib/format';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';

defineProps<{ base: string; uuid: string }>();
type Card = { card_id: string; kind: string; state: string; source: string; expires_at: string | null; issued_at: string; redeemed_at: string | null };
const cards = useResource<{ items: Card[] }>(() => '/v1/me/reset-cards');
const busy = ref('');
const failures: Record<string, string> = {
  reset_not_needed: 'You haven’t used any allowance in that window yet, so there is nothing to reset. The card is still yours.',
  reset_card_expired: 'This card has expired.', reset_card_unavailable: 'This card is no longer available.', reset_card_already_redeemed: 'This card was already used.',
};
const available = computed(() => (cards.data.value?.items ?? []).filter(card => card.state === 'available'));
const past = computed(() => (cards.data.value?.items ?? []).filter(card => card.state !== 'available'));
async function redeem(card: Card) {
  if (busy.value) return;
  if (!await askConfirm(`${resetKindHelp[card.kind]}\n\nYour extra AI credits are not affected. A used card can’t be returned.`, { title: `Use your ${resetKindLabels[card.kind]} card now?`, confirmLabel: 'Use card' })) return;
  busy.value = card.card_id;
  const result = await adminSend('/v1/me/reset-cards/redeem', 'POST', { card_id: card.card_id }, 'redeem-' + crypto.randomUUID());
  busy.value = '';
  if (result.ok) toast('Reset applied. Your usage window has been refreshed.');
  else toast(failures[result.code] ?? 'The card could not be used. Try again.', 'error');
  await cards.load();
}
onMounted(cards.load);
</script>

<template>
  <PageHeader title="Reset cards" description="Use a card to refresh a usage window early. Cards never change your extra AI credits." />
  <StateView :state="cards.state.value" :error="cards.error.value" :has-data="!!cards.data.value" label="reset cards" @retry="cards.load">
    <EmptyState v-if="!cards.data.value?.items.length" :icon="RefreshCcw" title="You don’t have any reset cards" description="Reset cards can be received as gifts or with promotions. When you have one, it appears here with its expiry date." />
    <template v-else>
      <section class="stack">
        <h2 style="font-size:var(--text-lg)">Available ({{ available.length }})</h2>
        <p v-if="!available.length" class="muted">No unused cards.</p>
        <div v-else class="grid-2">
          <article v-for="card in available" :key="card.card_id" class="value-card">
            <div class="row-between"><strong>{{ resetKindLabels[card.kind] }}</strong><StatusBadge status="available" /></div>
            <p class="value-sub">{{ resetKindHelp[card.kind] }}</p>
            <p class="subtle-text">Received {{ dateOnly(card.issued_at) }} · {{ card.expires_at ? 'expires ' + dateOnly(card.expires_at) : 'no expiry' }}</p>
            <div><button type="button" class="btn btn-primary" :disabled="!!busy" @click="redeem(card)"><span v-if="busy === card.card_id" class="spinner" aria-hidden="true" />Use card</button></div>
          </article>
        </div>
      </section>
      <section v-if="past.length" class="stack">
        <h2 style="font-size:var(--text-lg)">History</h2>
        <div class="list">
          <div v-for="card in past" :key="card.card_id" class="list-row"><span class="list-row-main"><span>{{ resetKindLabels[card.kind] }}</span><span>{{ card.redeemed_at ? 'Used ' + dateOnly(card.redeemed_at) : 'Received ' + dateOnly(card.issued_at) }}</span></span><StatusBadge :status="card.state" /></div>
        </div>
      </section>
    </template>
  </StateView>
</template>
