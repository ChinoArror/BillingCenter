<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Sparkles } from '@lucide/vue';
import { adminGet, adminSend, describeError } from '../lib/admin-api';
import { hasScope } from '../lib/session';
import { count, money } from '../lib/format';
import { credits, creditsToUnits, unitsToInput } from '../lib/credits';
import { toast } from '../lib/toast';
import StatusBadge from './ui/StatusBadge.vue';
import UiField from './ui/UiField.vue';

// AI credit top-up settings: the credits one HK$ buys (1 credit = US$1, so this is in effect an exchange rate; owner
// decision) and whether the store offers it. The amount range
// (HK$30–500) and one-year validity are fixed by the owner's decision; changing anything needs a reason and a recent sign-in.
type Settings = { enabled: boolean; units_per_hkd: number | null; stripe: 'ready' | 'not_set_up'; live: boolean; currency: string; min: number; max: number;
  validity_days: number; updated_at: number | null; sales: { orders: number; amount: number; credits: number } };
const data = ref<Settings | null>(null);
const loadError = ref('');
const enabled = ref(false);
const rate = ref('');
const rateUnits = computed(() => rate.value.trim() === '' ? null : creditsToUnits(rate.value));
const reason = ref('');
const error = ref('');
const busy = ref(false);
const canEdit = computed(() => hasScope('catalog:write'));
const validRate = computed(() => rate.value.trim() === '' || (rateUnits.value !== null && rateUnits.value <= 1_000_000));
const dirty = computed(() => !!data.value && (enabled.value !== data.value.enabled || rateUnits.value !== data.value.units_per_hkd));
const examples = computed(() => data.value && rateUnits.value && validRate.value ? [data.value.min, 100, data.value.max].filter((v, i, list) => list.indexOf(v) === i)
  .map(amount => ({ amount, credits: amount * rateUnits.value! })) : []);

async function load() {
  const result = await adminGet<Settings>('/v1/admin/credit-topup');
  if (!result.ok) { loadError.value = describeError(result.code); return; }
  data.value = result.data; enabled.value = result.data.enabled; rate.value = unitsToInput(result.data.units_per_hkd); loadError.value = '';
}
async function save() {
  error.value = '';
  if (!validRate.value) { error.value = 'Enter credits per HK$1 greater than 0 and at most 1, with up to 6 decimals, for example 0.128.'; return; }
  if (enabled.value && rateUnits.value === null) { error.value = 'Set the credits per HK$1 before turning the top-up on.'; return; }
  if (reason.value.trim().length < 3) { error.value = 'Enter an audit reason of at least 3 characters.'; return; }
  busy.value = true;
  const result = await adminSend<Settings>('/v1/admin/credit-topup', 'POST', { enabled: enabled.value, units_per_hkd: rateUnits.value, reason: reason.value.trim() });
  busy.value = false;
  if (!result.ok) { error.value = describeError(result.code); return; }
  data.value = result.data; enabled.value = result.data.enabled; rate.value = unitsToInput(result.data.units_per_hkd); reason.value = '';
  toast(result.data.live ? 'Saved. The top-up is in the store.' : 'Saved. The top-up is not offered in the store.');
}
onMounted(load);
</script>

<template>
  <section class="panel" aria-labelledby="topup-title" style="margin-bottom:24px">
    <div class="panel-head"><div><h2 id="topup-title">AI credit top-up</h2>
      <p>Customers choose an amount from HK$30 to HK$500 and get credits at the rate you set, valid for one year. Top-ups are generally not refundable; an override is available when refunding an order. <a href="/user/docs/en/admin.html#top-up">Learn more</a></p></div>
      <StatusBadge v-if="data" :status="data.live ? 'active' : data.enabled ? 'pending' : 'paused'" :label="data.live ? 'In the store' : data.enabled ? 'Setting up' : 'Off'" /></div>
    <p v-if="loadError" class="callout" data-tone="danger" role="alert">{{ loadError }} <button type="button" class="link-button" @click="load">Try again</button></p>
    <div v-else-if="data" class="topup-admin">
      <div class="topup-admin-form">
        <UiField label="Credits per HK$1" hint="1 credit = US$1 of AI usage, so this is the HK$ to US$ rate you choose, for example 0.128. Applies to top-ups started after you save; open checkouts keep the credits they quoted." :error="error" v-slot="{ id, describedby, invalid }">
          <input :id="id" v-model="rate" class="input" inputmode="decimal" placeholder="Not set" :disabled="!canEdit"
            :aria-describedby="describedby" :aria-invalid="invalid">
        </UiField>
        <label class="check"><input v-model="enabled" type="checkbox" :disabled="!canEdit"><span class="check-copy"><strong>Offer the top-up in the store</strong><small>Turning it on sets up the product on Stripe the first time.</small></span></label>
        <UiField v-if="canEdit && dirty" label="Audit reason" required v-slot="{ id }"><textarea :id="id" v-model="reason" data-suggest="Credit top-up settings updated" class="textarea" rows="2" maxlength="300" /></UiField>
        <div v-if="canEdit" class="row"><button type="button" class="btn btn-primary btn-sm" :disabled="busy || !dirty" @click="save"><span v-if="busy" class="spinner" aria-hidden="true" />Save</button></div>
      </div>
      <div class="topup-admin-side">
        <div class="subtle-box">
          <div class="kv-row"><span>Preview</span><span class="subtle-text">{{ examples.length ? 'What customers get' : 'Set a rate to preview' }}</span></div>
          <div v-for="row in examples" :key="row.amount" class="kv-row"><span class="tabular">{{ money(row.amount * 100, 'hkd') }}</span><strong class="tabular"><Sparkles :size="12" aria-hidden="true" style="display:inline" /> {{ credits(row.credits) }} credits</strong></div>
        </div>
        <div class="subtle-box">
          <div class="kv-row"><span>Stripe product</span><span>{{ data.stripe === 'ready' ? 'Set up' : 'Set up when first turned on' }}</span></div>
          <div class="kv-row"><span>Paid top-ups</span><span class="tabular">{{ count(data.sales.orders) }} · {{ money(data.sales.amount, 'hkd') }}</span></div>
          <div class="kv-row"><span>Credits sold</span><span class="tabular">{{ credits(data.sales.credits) }}</span></div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.topup-admin { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--space-5, 20px); align-items: start; }
.topup-admin-form, .topup-admin-side { display: grid; gap: var(--space-3, 12px); }
@media (max-width: 760px) { .topup-admin { grid-template-columns: 1fr; } }
</style>
