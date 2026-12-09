<script setup lang="ts">
// The platform Owner account has default access to every App. Its AI allowance (fixed 5-hour and weekly windows, in
// US dollars of AI usage; see lib/credits) and storage capacity are set here; they apply to the Owner's own use of Apps and Billing AI.
import { onMounted, ref } from 'vue';
import { adminGet, adminSend, describeError } from '../lib/admin-api';
import { bytes, dateTime } from '../lib/format';
import { useFieldErrors } from '../lib/forms';
import { credits, creditsToUnits, unitsToInput } from '../lib/credits';
import { toast } from '../lib/toast';
import UiField from './ui/UiField.vue';

type Data = { settings: { session_units: number; weekly_units: number; storage_bytes: number; version: number; reason?: string; updated_at?: number };
  applied: { version: number; session_units: number; weekly_units: number; state: string; applied_at: number | null } | null;
  storage: { limit_bytes: number; used_bytes: number }; usage: Record<string, unknown> | null };
const data = ref<Data | null>(null);
const failed = ref('');
const form = ref({ session: '', weekly: '', storageGb: '', reason: '' });
const errors = useFieldErrors();
const busy = ref(false);
const GB = 1024 ** 3;

async function load() {
  const result = await adminGet<Data>('/v1/admin/owner-allowance');
  if (!result.ok) { failed.value = describeError(result.code); return; }
  data.value = result.data;
  const s = result.data.settings;
  form.value = { session: unitsToInput(s.session_units), weekly: unitsToInput(s.weekly_units), storageGb: s.storage_bytes ? String(+(s.storage_bytes / GB).toFixed(2)) : '', reason: '' };
}
async function save() {
  const session = form.value.session.trim() === '' || form.value.session.trim() === '0' ? 0 : creditsToUnits(form.value.session) ?? -1;
  const weekly = form.value.weekly.trim() === '' || form.value.weekly.trim() === '0' ? 0 : creditsToUnits(form.value.weekly) ?? -1;
  const gb = form.value.storageGb.trim() === '' ? 0 : Number(form.value.storageGb);
  const e: Record<string, string> = {};
  if (session < 0) e.session = 'Enter a US$ amount (0 or more), for example 5.';
  if (weekly < 0) e.weekly = 'Enter a US$ amount (0 or more), for example 40.';
  else if (session > weekly) e.session = 'The 5-hour allowance can’t be larger than the weekly allowance.';
  if (!(gb >= 0) || gb > 102400) e.storage = 'Enter 0–102,400 GB.';
  if (form.value.reason.trim().length < 3) e.reason = 'Enter an audit reason of at least 3 characters.';
  errors.value = e; if (Object.keys(e).length) return;
  busy.value = true;
  const result = await adminSend<Data>('/v1/admin/owner-allowance', 'PUT', { session_units: session, weekly_units: weekly, storage_bytes: Math.round(gb * GB),
    expected_version: data.value?.settings.version ?? 0, reason: form.value.reason.trim() });
  busy.value = false;
  if (!result.ok) { errors.value = { reason: result.code === 'owner_allowance_conflict' ? 'These settings changed in the meantime. Reload and review them.' : describeError(result.code) }; return; }
  toast('Owner allowances saved.');
  await load();
}
onMounted(load);
</script>

<template>
  <section class="panel" aria-labelledby="owner-allowance-title">
    <div class="panel-head"><div><h2 id="owner-allowance-title">Owner account limits</h2>
      <p>The Owner can open every App. Set its AI allowance and storage here; leave a field empty for none.</p></div></div>
    <div class="panel-body stack">
      <p v-if="failed" class="field-error" role="alert">{{ failed }}</p>
      <template v-if="data">
        <div class="kv-grid">
          <div class="kv-row"><span>AI allowance in effect</span><span>{{ data.applied && data.applied.state === 'applied' && (data.applied.session_units || data.applied.weekly_units)
            ? `US$${credits(data.applied.session_units, 6)} per 5 hours · US$${credits(data.applied.weekly_units, 6)} per week` : 'None' }}</span></div>
          <div class="kv-row"><span>Storage</span><span>{{ bytes(data.storage.used_bytes) }} used of {{ data.storage.limit_bytes ? bytes(data.storage.limit_bytes) : 'none' }}</span></div>
          <div v-if="data.settings.updated_at" class="kv-row"><span>Last change</span><span>{{ dateTime(data.settings.updated_at) }} · {{ data.settings.reason }}</span></div>
        </div>
        <div class="form-grid">
          <UiField label="5-hour allowance (US$)" hint="AI usage per fixed 5-hour window, at provider cost." optional :error="errors.session" v-slot="{ id, describedby, invalid }">
            <input :id="id" v-model="form.session" class="input" inputmode="decimal" placeholder="US$" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
          <UiField label="Weekly allowance (US$)" hint="AI usage per fixed weekly window." optional :error="errors.weekly" v-slot="{ id, describedby, invalid }">
            <input :id="id" v-model="form.weekly" class="input" inputmode="decimal" placeholder="US$" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
          <UiField label="Storage (GB)" hint="Shared across Apps." optional :error="errors.storage" v-slot="{ id, describedby, invalid }">
            <input :id="id" v-model="form.storageGb" class="input" inputmode="decimal" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
        </div>
        <UiField label="Audit reason" required :error="errors.reason" v-slot="{ id, describedby, invalid }">
          <input :id="id" v-model="form.reason" data-suggest="Owner allowance adjusted" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
        <div><button type="button" class="btn btn-primary" :disabled="busy" @click="save"><span v-if="busy" class="spinner" aria-hidden="true" />Save limits</button></div>
      </template>
      <span v-else-if="!failed" class="skeleton" style="height:80px" />
    </div>
  </section>
</template>
