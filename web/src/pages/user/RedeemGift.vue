<script setup lang="ts">
// Redeem a gift code: each code works once; several codes add up (an App you already own isn't granted twice).
import { computed, onMounted, ref } from 'vue';
import { Gift } from '@lucide/vue';
import { adminSend, describeError } from '../../lib/admin-api';
import { useResource } from '../../lib/resource';
import { dateOnly } from '../../lib/format';
import { loadApps, appName, type AdminApp } from '../../lib/admin-data';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import UiField from '../../components/ui/UiField.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';

type Redemption = { redemption_id: string; label: string | null; lifetime_app_ids: string[]; state: string; source: string; updated_at: number; revoked_at: number | null };
const history = useResource<{ items: Redemption[] }>(() => '/v1/me/gift-codes');
const code = ref('');
const error = ref('');
const busy = ref(false);
const apps = ref<AdminApp[]>([]);
const failures: Record<string, string> = {
  gift_code_invalid: 'That code isn’t valid. Check it and try again — codes start with “ag_”.',
  gift_code_used: 'This code has already been redeemed.',
  gift_code_unavailable: 'This code can’t be redeemed right now: it may have expired, been withdrawn, or the gift has run out.',
  gift_codes_unavailable: 'Gift codes aren’t available at the moment.',
};
const label = (id: string) => appName(apps.value, id) || id;
const items = computed(() => history.data.value?.items ?? []);
async function redeem() {
  error.value = '';
  const value = code.value.trim();
  if (!/^ag_[A-Za-z0-9_-]{22,64}$/.test(value)) { error.value = failures.gift_code_invalid; return; }
  busy.value = true;
  const result = await adminSend<{ lifetime_app_ids: string[]; label: string | null }>('/v1/me/gift-codes/redeem', 'POST', { code: value });
  busy.value = false;
  if (!result.ok) { error.value = failures[result.code] ?? describeError(result.code); return; }
  code.value = '';
  toast(result.data.lifetime_app_ids.length ? `Gift redeemed: ${result.data.lifetime_app_ids.map(label).join(', ')} added to your Apps.` : 'Gift redeemed.');
  await history.load();
}
onMounted(async () => { await history.load(); apps.value = await fetch('/v1/catalog').then(r => r.json()).then(b => (b.items ?? []).map((i: { app_id?: string; appId?: string; name: string }) => ({ app_id: i.app_id ?? i.appId, display_name: i.name }) as unknown as AdminApp)).catch(() => []); });
void loadApps;
</script>

<template>
  <PageHeader title="Redeem gift code" description="Enter a gift code you received. Each code works once; gifts from several codes add up." />
  <section class="panel"><div class="panel-body">
    <form class="row" style="gap:12px;align-items:flex-end;flex-wrap:wrap" @submit.prevent="redeem">
      <UiField label="Gift code" :error="error" style="flex:1;min-width:16rem" v-slot="{ id, describedby, invalid }">
        <input :id="id" v-model="code" class="input mono" autocomplete="off" spellcheck="false" placeholder="ag_…" :aria-describedby="describedby" :aria-invalid="invalid" @input="error = ''">
      </UiField>
      <button class="btn btn-primary" :disabled="busy || !code.trim()"><span v-if="busy" class="spinner" aria-hidden="true" /><Gift v-else :size="16" aria-hidden="true" />Redeem</button>
    </form>
  </div></section>
  <section v-if="items.length" class="panel">
    <div class="panel-head"><div><h2>Your gifts</h2><p>Codes redeemed with this account, newest first</p></div></div>
    <div class="list">
      <div v-for="item in items" :key="item.redemption_id" class="list-row">
        <span class="list-row-main"><span>{{ item.lifetime_app_ids.map(label).join(', ') || item.label || 'Gift' }}</span>
          <span>{{ item.source === 'registration' ? 'At registration' : 'Redeemed' }} · {{ dateOnly(item.updated_at) }}{{ item.revoked_at ? ' · withdrawn ' + dateOnly(item.revoked_at) : '' }}</span></span>
        <StatusBadge :status="item.revoked_at ? 'revoked' : item.state === 'fulfilled' ? 'active' : 'pending'" :label="item.revoked_at ? 'Withdrawn' : item.state === 'fulfilled' ? 'Added' : 'Being added'" />
      </div>
    </div>
  </section>
</template>
