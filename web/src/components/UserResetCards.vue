<script setup lang="ts">
import { askConfirm } from '../lib/confirm';
import { onMounted, ref } from 'vue';
import { adminGet, adminSend, formatIso, resetKindLabels } from '../lib/admin-api';

type Card = { card_id: string; kind: string; state: string; source: string; expires_at: string | null; issued_at: string; redeemed_at: string | null };
type Meter = { app_id: string; meter_code: string; display_name: string; unit: string; available: number; used: number; limit: number };

const cards = ref<Card[] | null>(null);
const meters = ref<Meter[]>([]);
const error = ref(false);
const message = ref('');
const busy = ref('');
const descriptions: Record<string, string> = {
  session: 'Starts a fresh 5-hour window on your next use.',
  weekly: 'Starts a fresh Weekly window on your next use.',
  full: 'Starts fresh 5-hour and Weekly windows on your next use.',
  forgiveness: 'Gives back the usage counted in your current windows without changing when they reset.',
};
const failures: Record<string, string> = {
  reset_not_needed: 'You have not used any of your allowance yet, so there is nothing to reset. The card is still yours.',
  reset_card_expired: 'This card has expired.',
  reset_card_unavailable: 'This card is no longer available.',
  reset_card_already_redeemed: 'This card was already used.',
};

async function load() {
  error.value = false;
  const [list, meterList] = await Promise.all([adminGet<{ items: Card[] }>('/v1/me/reset-cards'), adminGet<{ items: Meter[] }>('/v1/me/meters')]);
  if (list.ok) cards.value = list.data.items; else error.value = true;
  if (meterList.ok) meters.value = meterList.data.items;
}

async function redeem(card: Card) {
  if (!await askConfirm(descriptions[card.kind], { title: `Use your ${resetKindLabels[card.kind]} card now?`, confirmLabel: 'Use card' })) return;
  busy.value = card.card_id;
  message.value = '';
  const result = await adminSend('/v1/me/reset-cards/redeem', 'POST', { card_id: card.card_id }, 'redeem-' + crypto.randomUUID());
  busy.value = '';
  message.value = result.ok ? 'Reset applied. Your usage has been updated.' : failures[result.code] ?? 'The card could not be used. Please try again.';
  await load();
}
onMounted(load);
</script>

<template>
  <section class="section-stack">
    <article class="ui-card section-stack" aria-labelledby="cards-heading">
      <h2 id="cards-heading">Reset cards</h2>
      <p class="muted">Reset cards refresh your plan usage windows. They never change your Extra AI Credits.</p>
      <p v-if="error" role="alert">We couldn't load your reset cards. <button class="ui-button-secondary" type="button" @click="load">Try again</button></p>
      <p v-else-if="!cards" role="status">Loading reset cards…</p>
      <ul v-else-if="cards.length" class="card-list">
        <li v-for="card in cards" :key="card.card_id" class="ui-card-subtle section-stack">
          <div class="inline-form spread">
            <strong>{{ resetKindLabels[card.kind] }}</strong>
            <span class="status-pill" :class="card.state === 'available' ? 'status-pill--success' : 'status-pill--primary'">{{ card.state === 'available' ? 'Available' : card.state === 'redeemed' ? 'Used' : card.state === 'expired' ? 'Expired' : 'Revoked' }}</span>
          </div>
          <p class="muted">{{ descriptions[card.kind] }}</p>
          <p class="muted"><small>Received {{ formatIso(card.issued_at) }}<template v-if="card.expires_at"> · expires {{ formatIso(card.expires_at) }}</template><template v-if="card.redeemed_at"> · used {{ formatIso(card.redeemed_at) }}</template></small></p>
          <button v-if="card.state === 'available'" class="ui-button-primary" type="button" :disabled="busy === card.card_id" @click="redeem(card)">Use card</button>
        </li>
      </ul>
      <p v-else class="muted">You don't have any reset cards yet.</p>
      <p v-if="message" role="status">{{ message }}</p>
    </article>
    <article v-if="meters.length" class="ui-card section-stack" aria-labelledby="meters-heading">
      <h2 id="meters-heading">App resources</h2>
      <ul class="plain-list">
        <li v-for="meter in meters" :key="meter.app_id + meter.meter_code"><strong>{{ meter.display_name }}</strong> ({{ meter.app_id }}) · {{ meter.available.toLocaleString('en') }} of {{ meter.limit.toLocaleString('en') }} {{ meter.unit }} available</li>
      </ul>
    </article>
  </section>
</template>
