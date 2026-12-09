<script setup lang="ts">
import { useFieldErrors } from '../../lib/forms';
import { computed, onMounted, ref, watch } from 'vue';
import { Gauge, Plus } from '@lucide/vue';
import { adminSend, describeError } from '../../lib/admin-api';
import { count, dateTime } from '../../lib/format';
import { invalidate, loadApps, loadMeters, appName, slugify, type AdminApp, type Meter } from '../../lib/admin-data';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiField from '../../components/ui/UiField.vue';
import UiSelect from '../../components/ui/UiSelect.vue';
import AppPicker from '../../components/ui/AppPicker.vue';

// Meters let Apps reserve, commit and release business resources such as exports or projects. Every change is a new version.
const meters = ref<Meter[] | null>(null);
const apps = ref<AdminApp[]>([]);
const error = ref('');
const open = ref(false);
const editing = ref<Meter | null>(null);
const busy = ref(false);
const errors = useFieldErrors();
const codeTouched = ref(false);
const blank = () => ({ app_id: null as string | null, meter_code: '', display_name: '', unit: '', meter_kind: 'consumable', included_quantity: 0, reservation_ttl_seconds: 900, state: 'active', reason: '' });
const form = ref(blank());
watch(() => form.value.display_name, name => { if (!editing.value && !codeTouched.value) form.value.meter_code = slugify(name, 40).replace(/^[^a-z]+/, '').replace(/-/g, '_'); });
const ttlOptions = [60, 300, 600, 900, 1800, 3600, 21600, 86400].map(value => ({ value, label: value < 3600 ? `${value / 60} minutes` : `${value / 3600} hour${value === 3600 ? '' : 's'}`, hint: value === 900 ? 'Recommended for most work' : undefined }));
const stateOptions = [{ value: 'active', label: 'Active', hint: 'Apps can reserve and commit' }, { value: 'paused', label: 'Paused', hint: 'New reservations are refused' }, { value: 'retired', label: 'Retired', hint: 'No longer used' }];
function create() { editing.value = null; form.value = blank(); codeTouched.value = false; errors.value = {}; open.value = true; }
function edit(meter: Meter) { editing.value = meter; form.value = { app_id: meter.app_id, meter_code: meter.meter_code, display_name: meter.display_name, unit: meter.unit, meter_kind: meter.meter_kind, included_quantity: meter.included_quantity, reservation_ttl_seconds: meter.reservation_ttl_seconds, state: meter.state, reason: '' }; errors.value = {}; open.value = true; }
async function save() {
  const f = form.value; const e: Record<string, string> = {};
  if (!f.app_id) e.app = 'Choose the App that uses this meter.';
  if (!f.display_name.trim()) e.name = 'Enter a name people will understand, such as “PDF exports”.';
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(f.meter_code)) e.code = 'Start with a letter; use lowercase letters, digits, _ or -.';
  if (!/^[A-Za-z][A-Za-z0-9 _-]{0,31}$/.test(f.unit)) e.unit = 'Enter a singular unit such as “export” or “project”.';
  if (!(Number.isSafeInteger(f.included_quantity) && f.included_quantity >= 0)) e.included = 'Enter a whole number, 0 or more.';
  if (f.reason.trim().length < 3) e.reason = 'Enter an audit reason of at least 3 characters.';
  errors.value = e; if (Object.keys(e).length) return;
  busy.value = true;
  const result = await adminSend('/v1/admin/meters', 'PUT', { ...f, reason: f.reason.trim(), expected_version: editing.value?.version });
  busy.value = false;
  if (!result.ok) { errors.value = { reason: describeError(result.code) }; return; }
  toast(editing.value ? 'Meter updated (new version).' : 'Meter created.');
  open.value = false; invalidate('meters'); await load();
}
async function load() { try { meters.value = await loadMeters(); } catch (e) { error.value = describeError((e as Error).message); } }
const dirty = computed(() => open.value && !!form.value.display_name && !editing.value);
onMounted(async () => { await load(); apps.value = await loadApps().catch(() => []); });
</script>

<template>
  <PageHeader title="Meters" description="Resource balances Apps can reserve, commit and release, such as exports or active projects. Each change creates a new version.">
    <button type="button" class="btn btn-primary" @click="create"><Plus :size="16" aria-hidden="true" />New meter</button>
  </PageHeader>
  <p v-if="error" class="callout" data-tone="danger" role="alert">{{ error }}</p>
  <div v-else-if="meters === null" class="stack-sm"><span v-for="n in 3" :key="n" class="skeleton" style="height:44px" /></div>
  <EmptyState v-else-if="!meters.length" :icon="Gauge" title="No meters yet" description="Create a meter for an App that counts something its users consume or occupy."><button type="button" class="btn btn-primary" @click="create">Create a meter</button></EmptyState>
  <div v-else class="table-wrap"><table class="table">
    <thead><tr><th>Meter</th><th>App</th><th>Kind</th><th class="num">Included per person</th><th>Reservations last</th><th>Status</th><th>Version</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
    <tbody><tr v-for="meter in meters" :key="meter.app_id + meter.meter_code">
      <td><div class="cell-main"><span>{{ meter.display_name }}</span><span class="mono">{{ meter.meter_code }} · per {{ meter.unit }}</span></div></td>
      <td>{{ appName(apps, meter.app_id) }}</td><td>{{ meter.meter_kind === 'capacity' ? 'Capacity' : 'Consumable' }}</td><td class="num">{{ count(meter.included_quantity) }}</td>
      <td>{{ ttlOptions.find(o => o.value === meter.reservation_ttl_seconds)?.label ?? meter.reservation_ttl_seconds + ' s' }}</td>
      <td><StatusBadge :status="meter.state" /></td><td class="subtle-text">v{{ meter.version }} · {{ dateTime(meter.updated_at) }}</td>
      <td class="actions"><button type="button" class="btn btn-secondary btn-sm" @click="edit(meter)">Edit</button></td>
    </tr></tbody></table></div>

  <UiDrawer :open="open" :title="editing ? 'Edit ' + editing.display_name : 'New meter'" :description="editing ? 'Saving creates a new version. The App and kind can’t change.' : 'Define what the App counts and how much each person gets.'" :dirty="dirty" :busy="busy" @close="open = false">
    <UiField label="App" required :error="errors.app" v-slot="{ id, describedby, invalid }"><AppPicker v-model="form.app_id" :apps="apps" :disabled="!!editing" :input-id="id" :describedby="describedby" :invalid="invalid" /></UiField>
    <UiField label="Name" hint="Shown to people in their Usage page, for example “PDF exports”." required :error="errors.name" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.display_name" class="input" maxlength="80" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
    <div class="form-grid">
      <UiField label="Meter code" :hint="editing ? 'Permanent.' : 'Used by the App’s SDK calls. Suggested from the name; permanent once created.'" required :error="errors.code" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.meter_code" class="input mono" :readonly="!!editing" :aria-describedby="describedby" :aria-invalid="invalid" @input="codeTouched = true"></UiField>
      <UiField label="Unit" hint="Singular, for example “export”." required :error="errors.unit" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.unit" class="input" maxlength="32" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
    </div>
    <fieldset class="stack-sm"><legend>Kind <span class="field-tag">{{ editing ? 'Permanent' : 'Required' }}</span></legend>
      <div class="option-grid">
        <label class="option-card check"><input v-model="form.meter_kind" type="radio" value="consumable" :disabled="!!editing"><span class="check-copy"><strong>Consumable</strong><small>Used up as people go, like exports or jobs.</small></span></label>
        <label class="option-card check"><input v-model="form.meter_kind" type="radio" value="capacity" :disabled="!!editing"><span class="check-copy"><strong>Capacity</strong><small>Occupied while in use and freed when removed, like active projects.</small></span></label>
      </div></fieldset>
    <div class="form-grid">
      <UiField label="Included per person" :hint="'How many ' + (form.unit || 'units') + ' everyone with access gets. 0 means only gifted units.'" required :error="errors.included" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.number="form.included_quantity" class="input" type="number" min="0" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      <UiField label="Reservations last" hint="How long an App may hold units before committing; unused reservations are released." required v-slot="{ id }"><UiSelect :id="id" v-model="form.reservation_ttl_seconds" :options="ttlOptions" label="Reservation lifetime" /></UiField>
    </div>
    <UiField label="Status" required v-slot="{ id }"><UiSelect :id="id" v-model="form.state" :options="stateOptions" label="Status" /></UiField>
    <UiField label="Audit reason" hint="Example: “Export Hub launch allowance”." required :error="errors.reason" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.reason" data-suggest="Meter allowance update" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
    <template #footer><button type="button" class="btn btn-secondary" :disabled="busy" @click="open = false">Cancel</button><button type="button" class="btn btn-primary" :disabled="busy" @click="save"><span v-if="busy" class="spinner" aria-hidden="true" />{{ editing ? 'Save new version' : 'Create meter' }}</button></template>
  </UiDrawer>
</template>
