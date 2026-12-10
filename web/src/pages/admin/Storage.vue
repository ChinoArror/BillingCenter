<script setup lang="ts">
import { useFieldErrors } from '../../lib/forms';
import { computed, onMounted, ref, watch } from 'vue';
import { ClipboardCheck, HardDrive, Info, Pencil, Plus } from '@lucide/vue';
import { adminGet, adminSend, describeError } from '../../lib/admin-api';
import { bytes, dateTime, relative } from '../../lib/format';
import { loadApps, appName, type AdminApp } from '../../lib/admin-data';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiField from '../../components/ui/UiField.vue';
import StorageOveragesPanel from '../../components/StorageOveragesPanel.vue';
import UiSelect from '../../components/ui/UiSelect.vue';
import AppPicker from '../../components/ui/AppPicker.vue';

// Storage capability per App: upload policy, logical usage recorded by Billing and the registration check.
// Physical bucket usage isn't measured by Billing and is shown as unknown rather than guessed.
type Policy = { app_id: string; policy_id: string; policy_version: number; enabled: boolean; allow_empty: boolean; max_file_size_bytes: number; multipart_enabled: boolean; multipart_threshold_bytes: number;
  part_size_bytes: number; default_concurrency: number; max_concurrency: number; max_active_uploads: number; allowed_transfer_modes: string[]; reservation_ttl_seconds: number; max_session_lifetime_seconds: number; quota_scope: string };
type Registration = { status: string; registry_version: number; storage_enabled: number; storage_policy_id: string | null; storage_protocol_version: number | null; policy_version: number | null };
const apps = ref<AdminApp[]>([]);
const appId = ref<string | null>(new URLSearchParams(location.search).get('app_id'));
const usage = ref<Array<{ app_id: string; used_bytes: number; last_observed_at: number | null }> | null>(null);
const physical = ref<{ state: string; observed_at: number | null } | null>(null);
const policies = ref<Array<{ policy: Policy; updated_by: string; updated_at: number }> | null>(null);
const check = ref<{ registration: Registration | null; checked_at: number } | null>(null);
const checking = ref(false);
const error = ref('');
const editing = ref<Policy | null>(null);
const creating = ref(false);   // a new policy (version 1) rather than a new version of an existing one
const busy = ref(false);
const errors = useFieldErrors();
const reason = ref('');
const storageApps = computed(() => apps.value.filter(app => app.storage_enabled || app.storage_policy_id || app.pending_storage_policy_id));
const mib = (value: number) => Math.round(value / 1048576);
const partSizes = [8, 16, 32, 64].map(size => ({ value: size * 1048576, label: size + ' MB' }));
// Apps whose registration waits for a storage policy can be chosen too: creating that policy is how their setup finishes.
const eligible = (app: AdminApp) => app.storage_enabled || app.storage_policy_id || app.pending_storage_policy_id ? true as const : 'Storage isn’t enabled for this App';
async function loadApp() {
  policies.value = null; check.value = null; error.value = '';
  if (!appId.value) return;
  history.replaceState(null, '', '/dash/storage?app_id=' + encodeURIComponent(appId.value));
  const result = await adminGet<{ items: Array<{ policy: Policy; updated_by: string; updated_at: number }> }>('/v1/admin/storage/policies?app_id=' + encodeURIComponent(appId.value));
  if (result.ok) policies.value = result.data.items; else error.value = describeError(result.code);
  await runCheck();
}
async function runCheck() {
  if (!appId.value) return;
  checking.value = true;
  const result = await adminGet<{ registration: Registration | null; checked_at: number }>('/v1/admin/storage/integration-check?app_id=' + encodeURIComponent(appId.value));
  checking.value = false;
  if (result.ok) check.value = result.data; else toast(describeError(result.code), 'error');
}
function edit(policy: Policy) { creating.value = false; editing.value = { ...policy, allowed_transfer_modes: [...policy.allowed_transfer_modes] }; reason.value = ''; errors.value = {}; }
// Starting values for a new policy: single uploads up to 20 MB, chunked uploads off, both transfer modes. The registration
// in AuthCenter names this policy ID; the App must already be in the Billing registry (its registration submitted).
function create() {
  if (!appId.value) return;
  creating.value = true; reason.value = ''; errors.value = {};
  editing.value = { app_id: appId.value, policy_id: check.value?.registration?.storage_policy_id || appId.value + '-files', policy_version: 0, enabled: true, allow_empty: false,
    max_file_size_bytes: 20 * 1048576, multipart_enabled: false, multipart_threshold_bytes: 64 * 1048576, part_size_bytes: 16 * 1048576,
    default_concurrency: 2, max_concurrency: 4, max_active_uploads: 10, allowed_transfer_modes: ['direct', 'proxy'],
    reservation_ttl_seconds: 900, max_session_lifetime_seconds: 86400, quota_scope: 'user_shared' };
}
async function save() {
  const p = editing.value; if (!p) return;
  const e: Record<string, string> = {};
  if (!(p.max_file_size_bytes >= 1048576)) e.max = 'Enter at least 1 MB.';
  if (p.default_concurrency > p.max_concurrency) e.concurrency = 'Default parallel parts can’t exceed the maximum.';
  if (!p.allowed_transfer_modes.length) e.modes = 'Allow at least one transfer mode.';
  if (creating.value && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(p.policy_id)) e.policy_id = 'Start with a letter or digit; then up to 63 letters, digits, dots, dashes or underscores.';
  if (reason.value.trim().length < 3) e.reason = 'Enter an audit reason of at least 3 characters.';
  errors.value = e; if (Object.keys(e).length) return;
  busy.value = true;
  const { policy_version, ...policy } = p;
  const result = creating.value
    ? await adminSend('/v1/admin/storage/policies', 'POST', { expected_version: 0, policy, reason: reason.value.trim() })
    : await adminSend('/v1/admin/storage/policies/' + encodeURIComponent(p.policy_id), 'PATCH', { expected_version: policy_version, policy, reason: reason.value.trim() });
  busy.value = false;
  if (!result.ok) {
    errors.value = result.code === 'policy_version_conflict' && creating.value ? { policy_id: 'A policy with this ID already exists, or this App isn’t in the Billing registry yet.' } : { reason: describeError(result.code) };
    return;
  }
  toast(creating.value ? `Storage policy ${p.policy_id} created.` : 'Storage policy saved as a new version.'); editing.value = null; await loadApp();
}
watch(appId, loadApp);
onMounted(async () => {
  apps.value = await loadApps().catch(() => []);
  const result = await adminGet<{ items: NonNullable<typeof usage.value>; physical: NonNullable<typeof physical.value> }>('/v1/admin/storage/usage');
  if (result.ok) { usage.value = result.data.items; physical.value = result.data.physical; } else usage.value = [];
  if (!appId.value && storageApps.value.length === 1) appId.value = storageApps.value[0].app_id; else await loadApp();
});
</script>

<template>
  <PageHeader title="Storage" description="Apps that store files with Billing: their upload policy, recorded usage and integration status." />
  <StorageOveragesPanel />
  <section class="panel">
    <div class="panel-head"><div><h2>Usage by App</h2><p>Logical size recorded by Billing from App reports</p></div></div>
    <div v-if="usage === null" class="panel-body"><span class="skeleton" style="height:60px" /></div>
    <EmptyState v-else-if="!usage.length" :icon="HardDrive" title="No storage usage recorded" description="Usage appears after an App with storage enabled reports its first upload." />
    <div v-else class="table-wrap flush"><table class="table"><thead><tr><th>App</th><th class="num">Logical size</th><th>Last report</th></tr></thead>
      <tbody><tr v-for="row in usage" :key="row.app_id"><td><button type="button" class="row-button" @click="appId = row.app_id"><span>{{ appName(apps, row.app_id) }}</span></button></td><td class="num">{{ bytes(row.used_bytes) }}</td><td class="subtle-text">{{ row.last_observed_at ? relative(row.last_observed_at) : '—' }}</td></tr></tbody></table></div>
    <div class="panel-foot row" style="gap:8px"><Info :size="15" aria-hidden="true" /><span class="subtle-text">Physical bucket usage: <strong>{{ !physical || physical.state === 'unknown' ? 'not measured' : physical.state }}</strong>. Billing records what Apps report; it doesn’t read the storage bucket.</span></div>
  </section>

  <section class="panel">
    <div class="panel-head"><div><h2>App policy and integration</h2><p>Choose an App to see its upload rules and whether its registration is complete</p></div></div>
    <div class="panel-body stack">
      <UiField label="App" hint="Apps with storage, including those waiting for their storage policy." required v-slot="{ id }"><AppPicker v-model="appId" :apps="apps" :eligible="eligible" :input-id="id" /></UiField>
      <p v-if="error" class="field-error" role="alert">{{ error }}</p>
      <p v-if="!storageApps.length && apps.length" class="muted">No App has storage enabled. Storage is enabled when an App is registered in AuthCenter with the storage capability.</p>
      <template v-if="appId">
        <div class="row-between"><h3 style="font-size:var(--text-md)">Integration check</h3><button type="button" class="btn btn-secondary btn-sm" :disabled="checking" @click="runCheck"><ClipboardCheck :size="14" aria-hidden="true" />{{ checking ? 'Checking…' : 'Run check' }}</button></div>
        <div v-if="check" class="subtle-box">
          <template v-if="check.registration">
            <div class="kv-row"><span>Registry</span><span>Version {{ check.registration.registry_version }} · <StatusBadge :status="check.registration.status" /></span></div>
            <div class="kv-row"><span>Storage metering</span><span>{{ check.registration.storage_enabled === 1 ? 'Enabled' : 'Disabled for this App' }}</span></div>
            <div class="kv-row"><span>Protocol</span><span>{{ check.registration.storage_protocol_version ?? 'Not verified' }}</span></div>
            <div class="kv-row"><span>Policy</span><span>{{ check.registration.policy_version ? check.registration.storage_policy_id + ' · version ' + check.registration.policy_version : 'No Billing policy' }}</span></div>
          </template>
          <p v-else>This App isn’t in the Billing registry. Check its registration and synchronization in AuthCenter.</p>
          <p class="subtle-text" style="margin-top:6px">Checked {{ dateTime(check.checked_at) }}. “Enabled” means configured, not that uploads were verified end to end.</p>
        </div>
        <h3 style="font-size:var(--text-md)">Upload policy</h3>
        <div v-if="policies === null" class="skeleton" style="height:80px" />
        <div v-else-if="!policies.length" class="subtle-box row-between">
          <span class="muted">{{ check?.registration ? 'No policy exists for this App yet. Its registration names the policy ID ' + (check.registration.storage_policy_id ?? '—') + '.' : 'No policy exists for this App yet. Submit its registration in AuthCenter first.' }}</span>
          <button v-if="check?.registration" type="button" class="btn btn-primary btn-sm" @click="create"><Plus :size="14" aria-hidden="true" />Create policy</button>
        </div>
        <div v-for="item in policies" v-else :key="item.policy.policy_id" class="subtle-box">
          <div class="row-between"><strong class="mono">{{ item.policy.policy_id }} · v{{ item.policy.policy_version }}</strong><span class="row"><StatusBadge :status="item.policy.enabled ? 'enabled' : 'disabled'" /><button type="button" class="btn btn-secondary btn-sm" @click="edit(item.policy)"><Pencil :size="13" aria-hidden="true" />Edit</button></span></div>
          <div class="kv-row"><span>Largest file</span><span>{{ bytes(item.policy.max_file_size_bytes) }}</span></div>
          <div class="kv-row"><span>Chunked uploads</span><span>{{ item.policy.multipart_enabled ? 'From ' + bytes(item.policy.multipart_threshold_bytes) + ' in ' + bytes(item.policy.part_size_bytes) + ' parts' : 'Off' }}</span></div>
          <div class="kv-row"><span>Parallel uploads</span><span>{{ item.policy.default_concurrency }} (max {{ item.policy.max_concurrency }}) · {{ item.policy.max_active_uploads }} active per person</span></div>
          <div class="kv-row"><span>Transfer</span><span>{{ item.policy.allowed_transfer_modes.map(m => m === 'direct' ? 'Direct' : 'Through Billing').join(', ') }}</span></div>
          <div class="kv-row"><span>Updated</span><span>{{ dateTime(item.updated_at) }}</span></div>
        </div>
      </template>
    </div>
  </section>

  <UiDrawer :open="!!editing" :title="creating ? 'Create a storage policy' : 'Edit policy ' + (editing?.policy_id ?? '')"
    :description="creating ? 'Sets the upload rules for ' + appName(apps, editing?.app_id ?? '') + '. Use the policy ID its AuthCenter registration names.' : 'Saving creates a new policy version. Uploads already in progress keep the rules they started with.'" :busy="busy" @close="editing = null">
    <template v-if="editing">
      <UiField v-if="creating" label="Policy ID" hint="Must match the policy ID in the App’s AuthCenter registration." required :error="errors.policy_id" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.trim="editing.policy_id" class="input mono" maxlength="64" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      <label class="switch-row" style="padding-top:0"><span class="switch-row-copy"><strong>Uploads enabled</strong><span>When off, new uploads are refused; stored files stay available.</span></span><input v-model="editing.enabled" type="checkbox" role="switch" class="switch"></label>
      <UiField label="Largest file (MB)" hint="Up to 3,072 MB." required :error="errors.max" v-slot="{ id, describedby, invalid }"><input :id="id" :value="mib(editing.max_file_size_bytes)" class="input" type="number" min="1" max="3072" :aria-describedby="describedby" :aria-invalid="invalid" @input="editing!.max_file_size_bytes = Number(($event.target as HTMLInputElement).value) * 1048576"></UiField>
      <label class="switch-row"><span class="switch-row-copy"><strong>Chunked uploads</strong><span>Large files upload in parts and can resume.</span></span><input v-model="editing.multipart_enabled" type="checkbox" role="switch" class="switch"></label>
      <div v-if="editing.multipart_enabled" class="form-grid">
        <UiField label="Use parts from (MB)" required v-slot="{ id }"><input :id="id" :value="mib(editing.multipart_threshold_bytes)" class="input" type="number" min="1" @input="editing!.multipart_threshold_bytes = Number(($event.target as HTMLInputElement).value) * 1048576"></UiField>
        <UiField label="Part size" required v-slot="{ id }"><UiSelect :id="id" v-model="editing.part_size_bytes" :options="partSizes" label="Part size" /></UiField>
      </div>
      <div class="form-grid">
        <UiField label="Default parallel parts" required :error="errors.concurrency" v-slot="{ id, invalid }"><input :id="id" v-model.number="editing.default_concurrency" class="input" type="number" min="1" max="16" :aria-invalid="invalid"></UiField>
        <UiField label="Maximum parallel parts" hint="1–16" required v-slot="{ id }"><input :id="id" v-model.number="editing.max_concurrency" class="input" type="number" min="1" max="16"></UiField>
        <UiField label="Active uploads per person" hint="1–100" required v-slot="{ id }"><input :id="id" v-model.number="editing.max_active_uploads" class="input" type="number" min="1" max="100"></UiField>
      </div>
      <fieldset class="stack-sm"><legend>Transfer modes</legend>
        <label class="check"><input v-model="editing.allowed_transfer_modes" type="checkbox" value="direct"><span class="check-copy"><span>Direct</span><small>Browsers upload straight to storage with signed URLs (recommended).</small></span></label>
        <label class="check"><input v-model="editing.allowed_transfer_modes" type="checkbox" value="proxy"><span class="check-copy"><span>Through Billing</span><small>For clients that can’t upload directly; about 96 MB per request.</small></span></label>
        <span v-if="errors.modes" class="field-error">{{ errors.modes }}</span></fieldset>
      <label class="check"><input v-model="editing.allow_empty" type="checkbox"><span class="check-copy"><span>Allow empty (0-byte) files</span></span></label>
      <UiField label="Audit reason" required :error="errors.reason" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="reason" data-suggest="Storage policy update" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
    </template>
    <template #footer><button type="button" class="btn btn-secondary" :disabled="busy" @click="editing = null">Cancel</button><button type="button" class="btn btn-primary" :disabled="busy" @click="save"><span v-if="busy" class="spinner" aria-hidden="true" />{{ creating ? 'Create policy' : 'Save new version' }}</button></template>
  </UiDrawer>
</template>
