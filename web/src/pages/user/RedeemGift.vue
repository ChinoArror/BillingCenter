<script setup lang="ts">
// Redeem a gift code: each code works once; gifts from several codes add up (an App you already own isn't granted twice).
import { computed, onMounted, ref } from 'vue';
import { Gift } from '@lucide/vue';
import { adminSend, describeError } from '../../lib/admin-api';
import { useResource } from '../../lib/resource';
import { count, dateOnly, resetKindLabels } from '../../lib/format';
import { credits } from '../../lib/credits';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import UiField from '../../components/ui/UiField.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';

type Part = { kind: string; state?: string; app_ids?: string[]; units?: number; bytes?: number; count?: number; reset_kind?: string; quantity?: number; meter_code?: string; expires_at?: number | null };
type Redemption = { code_id: string; label: string; redeemed_at: number; state: string; revoked_at: number | null; components: Part[] };
const history = useResource<{ items: Redemption[] }>(() => '/v1/me/gift-codes');
const code = ref('');
const error = ref('');
const busy = ref(false);
const appNames = ref<Record<string, string>>({});
const failures: Record<string, string> = {
  gift_code_invalid: 'That code isn’t valid. Check it and try again: codes have 16 letters and digits, like ABCD-EFGH-JKLM-NPQR.',
  gift_code_used: 'This code has already been redeemed.',
  gift_code_unavailable: 'This code can’t be redeemed: it has expired or was withdrawn.',
  gift_code_attempts_exceeded: 'Too many attempts. Wait an hour and try again.',
  gift_codes_unavailable: 'Gift codes aren’t available at the moment. Try again later.',
};
const items = computed(() => history.data.value?.items ?? []);
const size = (bytes: number) => bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, '') + ' GB' : Math.round(bytes / 1024 ** 2) + ' MB';
function describe(part: Part) {
  switch (part.kind) {
    case 'lifetime_apps': return (part.app_ids ?? []).map(id => appNames.value[id] ?? id).join(', ');
    case 'credits': return `${credits(part.units)} AI credits${part.expires_at ? ' (until ' + dateOnly(part.expires_at) + ')' : ''}`;
    case 'storage': return `${size(part.bytes ?? 0)} storage${part.expires_at ? ' (until ' + dateOnly(part.expires_at) + ')' : ''}`;
    case 'reset_cards': return `${part.count} ${resetKindLabels[part.reset_kind ?? ''] ?? ''} reset card${part.count === 1 ? '' : 's'}`;
    case 'immediate_reset': return 'A usage reset';
    case 'meter': return `${count(part.quantity ?? 0)} ${part.meter_code ?? 'meter'} units`;
    default: return part.kind;
  }
}
const summary = (parts: Part[]) => parts.filter(part => part.state !== 'no_op').map(describe).filter(Boolean).join(' · ') || 'Gift';
async function redeem() {
  error.value = '';
  const value = code.value.trim();
  if (value.replace(/[\s-]/g, '').length !== 16) { error.value = failures.gift_code_invalid; return; }
  busy.value = true;
  const result = await adminSend<{ state: string; label: string; components: Part[] }>('/v1/me/gift-codes/redeem', 'POST', { code: value });
  busy.value = false;
  if (!result.ok) { error.value = failures[result.code] ?? describeError(result.code); return; }
  code.value = '';
  if (result.data.state === 'already_redeemed') toast('You already redeemed this code.', 'info');
  else toast(result.data.state === 'redeemed' ? `Gift redeemed: ${summary(result.data.components)}.` : 'Gift redeemed. It’s being added to your account.');
  await history.load();
}
onMounted(async () => {
  await history.load();
  const catalog = await fetch('/v1/catalog').then(r => r.json()).catch(() => ({ items: [] }));
  appNames.value = Object.fromEntries((catalog.items ?? []).map((i: { app_id?: string; name: string }) => [i.app_id ?? '', i.name]));
});
</script>

<template>
  <PageHeader title="Redeem gift code" description="Enter a gift code you received. Each code works once; gifts from several codes add up." docs="/user/docs/en/payments.html#gift-codes" />
  <section class="panel"><div class="panel-body">
    <form class="row" style="gap:12px;align-items:flex-end;flex-wrap:wrap" @submit.prevent="redeem">
      <UiField label="Gift code" :error="error" style="flex:1;min-width:16rem" v-slot="{ id, describedby, invalid }">
        <input :id="id" v-model="code" class="input mono" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD-EFGH-JKLM-NPQR" maxlength="24" :aria-describedby="describedby" :aria-invalid="invalid" @input="error = ''">
      </UiField>
      <button class="btn btn-primary" :disabled="busy || !code.trim()"><span v-if="busy" class="spinner" aria-hidden="true" /><Gift v-else :size="16" aria-hidden="true" />Redeem</button>
    </form>
  </div></section>
  <section v-if="items.length" class="panel">
    <div class="panel-head"><div><h2>Your gifts</h2><p>Codes redeemed with this account, newest first</p></div></div>
    <div class="list">
      <div v-for="item in items" :key="item.code_id" class="list-row">
        <span class="list-row-main"><span>{{ summary(item.components) }}</span>
          <span>{{ item.label }} · redeemed {{ dateOnly(item.redeemed_at) }}{{ item.revoked_at ? ' · withdrawn ' + dateOnly(item.revoked_at) : '' }}</span></span>
        <StatusBadge :status="item.revoked_at || item.state === 'revoked' || item.state === 'revoking' ? 'revoked' : item.state === 'fulfilled' ? 'active' : 'pending'"
          :label="item.revoked_at || item.state === 'revoked' || item.state === 'revoking' ? 'Withdrawn' : item.state === 'fulfilled' ? 'Added' : 'Being added'" />
      </div>
    </div>
  </section>
</template>
