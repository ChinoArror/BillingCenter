<script setup lang="ts">
import { useFieldErrors } from '../../lib/forms';
import { computed, onMounted, ref, watch } from 'vue';
import { Copy, Info, Plus, Ticket } from '@lucide/vue';
import { adminGet, adminSend, describeError } from '../../lib/admin-api';
import { askReason } from '../../lib/confirm';
import { hasScope } from '../../lib/session';
import { dateInputToEpoch, dateOnly, dateTime, todayInput } from '../../lib/format';
import { loadApps, appName, slugify, type AdminApp } from '../../lib/admin-data';
import { useResource } from '../../lib/resource';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiField from '../../components/ui/UiField.vue';
import UiDatePicker from '../../components/ui/UiDatePicker.vue';
import AppPicker from '../../components/ui/AppPicker.vue';

type Campaign = { campaign_id: string; label: string | null; version: number; capacity: number; enabled: boolean; lifetime_app_ids: string[];
  claimed: number; fulfilled: number; reconcile_required: number; active_codes: number; updated_at: number | null };
type Code = { code_id: string; code_hint: string | null; state: string; not_before: number; expires_at: number; created_at: number | null };
const list = useResource<{ items: Campaign[]; signup_gifts_enabled: boolean }>(() => '/v1/admin/registration-gifts');
const canWrite = computed(() => hasScope('grants:write'));
const apps = ref<AdminApp[]>([]);
const editing = ref<Campaign | null>(null);
const drawer = ref(false);
const blank = () => ({ campaign_id: '', label: '', capacity: 100, enabled: true, lifetime_app_ids: [] as string[], reason: '', expected_version: 0 });
const form = ref(blank());
const idTouched = ref(false);
const errors = useFieldErrors();
const busy = ref(false);
const codesFor = ref<Campaign | null>(null);
const codes = ref<Code[] | null>(null);
const issued = ref<string[]>([]);
const issue = ref({ count: 10, expires: todayInput(30), reason: '' });
const issueErrors = useFieldErrors();
const giftErrors: Record<string, string> = {
  invalid_campaign_id: 'Use 3–64 lowercase letters, digits, hyphens or underscores, starting with a letter or digit.',
  invalid_gift_apps: 'Choose between 1 and 32 lifetime Apps.', campaign_version_conflict: 'This campaign changed in the meantime. Close and reopen it.',
  audit_reason_required: 'Enter an audit reason of at least 3 characters.', invalid_code_window: 'Choose an expiry date in the future, at most one year ahead.',
  invalid_code_count: 'Issue between 1 and 200 codes at a time.',
};
const explain = (code: string) => giftErrors[code] ?? describeError(code);
const lifetimeEligible = (app: AdminApp) => app.access_model !== 'lifetime' ? 'Only lifetime Apps can be granted at signup' : app.status !== 'active' ? 'App is not active' : true as const;
watch(() => form.value.label, label => { if (!editing.value && !idTouched.value) form.value.campaign_id = slugify(label, 40) || ''; });
const idValid = computed(() => /^[a-z0-9][a-z0-9_-]{2,63}$/.test(form.value.campaign_id));

function create() { editing.value = null; form.value = blank(); idTouched.value = false; errors.value = {}; drawer.value = true; }
function edit(campaign: Campaign) {
  editing.value = campaign; errors.value = {};
  form.value = { campaign_id: campaign.campaign_id, label: campaign.label ?? '', capacity: campaign.capacity, enabled: campaign.enabled, lifetime_app_ids: [...campaign.lifetime_app_ids], reason: '', expected_version: campaign.version };
  drawer.value = true;
}
async function save() {
  const e: Record<string, string> = {};
  if (!form.value.label.trim()) e.label = 'Give the campaign a name people on your team will recognise.';
  if (!idValid.value) e.campaign_id = giftErrors.invalid_campaign_id;
  if (!(Number.isSafeInteger(form.value.capacity) && form.value.capacity >= 0 && form.value.capacity <= 1000000)) e.capacity = 'Enter a whole number between 0 and 1,000,000.';
  if (!form.value.lifetime_app_ids.length) e.apps = 'Choose at least one lifetime App.';
  if (form.value.reason.trim().length < 3) e.reason = 'Enter an audit reason of at least 3 characters.';
  errors.value = e;
  if (Object.keys(e).length) return;
  busy.value = true;
  const result = await adminSend<{ version: number }>('/v1/admin/registration-gifts', 'POST', { ...form.value, label: form.value.label.trim(), reason: form.value.reason.trim() });
  busy.value = false;
  if (!result.ok) { errors.value = { form: explain(result.code) }; return; }
  toast(editing.value ? 'Campaign updated.' : 'Campaign created.');
  drawer.value = false;
  await list.load();
}
async function openCodes(campaign: Campaign) {
  codesFor.value = campaign; codes.value = null; issued.value = []; issueErrors.value = {}; issue.value = { count: 10, expires: todayInput(30), reason: '' };
  const result = await adminGet<{ items: Code[] }>(`/v1/admin/registration-gifts/${campaign.campaign_id}/codes`);
  codes.value = result.ok ? result.data.items : [];
}
async function issueCodes() {
  if (!codesFor.value) return;
  const e: Record<string, string> = {};
  if (!(issue.value.count >= 1 && issue.value.count <= 200)) e.count = giftErrors.invalid_code_count;
  if (!dateInputToEpoch(issue.value.expires)) e.expires = giftErrors.invalid_code_window;
  if (issue.value.reason.trim().length < 3) e.reason = giftErrors.audit_reason_required;
  issueErrors.value = e;
  if (Object.keys(e).length) return;
  busy.value = true;
  const result = await adminSend<{ codes: string[] }>(`/v1/admin/registration-gifts/${codesFor.value.campaign_id}/codes`, 'POST', { count: issue.value.count, expires_at: dateInputToEpoch(issue.value.expires), reason: issue.value.reason.trim() });
  busy.value = false;
  if (!result.ok) { issueErrors.value = { form: explain(result.code) }; return; }
  const fresh = result.data.codes;
  await openCodes(codesFor.value);
  issued.value = fresh;
  toast(`${fresh.length} code${fresh.length === 1 ? '' : 's'} created. Copy them now — they won’t be shown again.`, 'info', { ms: 6000 });
  await list.load();
}
// Revoking a redeemed code withdraws what it granted that is still unused (the App access from that code); access the
// person has from purchases or other gifts stays.
async function revoke(ids: string[] | 'all', redeemed = false) {
  if (!codesFor.value) return;
  const granted = codesFor.value.lifetime_app_ids.map(id => appName(apps.value, id)).join(', ');
  const reason = await askReason(redeemed ? `The person who redeemed this code loses the access it granted (${granted}). Access from purchases or other gifts stays. This can’t be undone.`
    : ids === 'all' ? 'Every unused code in this campaign stops working. Codes already redeemed are not affected.' : 'This code can no longer be redeemed.',
    { title: redeemed ? 'Revoke this redeemed code?' : ids === 'all' ? 'Revoke all unused codes?' : 'Revoke this code?', confirmLabel: 'Revoke', tone: 'danger' });
  if (!reason) return;
  const result = await adminSend<{ revoked: number; grants_ended: number }>(`/v1/admin/registration-gifts/${codesFor.value.campaign_id}/codes/revoke`, 'POST',
    ids === 'all' ? { all_active: true, reason } : { code_ids: ids, reason, include_redeemed: redeemed });
  if (result.ok) toast(redeemed ? `Code revoked; ${result.data.grants_ended} App access${result.data.grants_ended === 1 ? '' : 'es'} withdrawn.` : `${result.data.revoked} code${result.data.revoked === 1 ? '' : 's'} revoked.`);
  else toast(explain(result.code), 'error');
  await openCodes(codesFor.value); await list.load();
}
async function copyCodes() {
  try { await navigator.clipboard.writeText(issued.value.join('\n')); toast('Codes copied to the clipboard.'); }
  catch { toast('Copy failed. Select the codes and copy them manually.', 'error'); }
}
const dirty = computed(() => drawer.value && JSON.stringify(form.value) !== JSON.stringify(editing.value ? { campaign_id: editing.value.campaign_id, label: editing.value.label ?? '', capacity: editing.value.capacity, enabled: editing.value.enabled, lifetime_app_ids: editing.value.lifetime_app_ids, reason: '', expected_version: editing.value.version } : blank()));
onMounted(async () => { await list.load(); apps.value = await loadApps().catch(() => []); });
</script>

<template>
  <PageHeader title="Gift codes" description="One-time codes that give lifetime access to selected Apps. People redeem them on Billing’s Redeem gift code page (or while signing up); gifts from several codes add up.">
    <button v-if="canWrite" type="button" class="btn btn-primary" @click="create"><Plus :size="16" aria-hidden="true" />New campaign</button>
  </PageHeader>
  <div v-if="list.data.value && !list.data.value.signup_gifts_enabled" class="callout" data-tone="warning"><Info :size="18" aria-hidden="true" />
    <div class="callout-body"><strong>Code redemption is turned off for this deployment</strong><span>You can prepare campaigns and codes, but signup won’t accept codes until the deployment setting is enabled. A campaign’s own “Enabled” switch is separate from this setting.</span></div></div>
  <StateView :state="list.state.value" :error="list.error.value" :has-data="!!list.data.value" label="campaigns" @retry="list.load">
    <EmptyState v-if="!list.data.value?.items.length" :icon="Ticket" title="No campaigns yet" description="Create a campaign, choose the Apps it grants and issue codes to share.">
      <button v-if="canWrite" type="button" class="btn btn-primary" @click="create">Create a campaign</button>
    </EmptyState>
    <div v-else class="table-wrap"><table class="table">
      <thead><tr><th>Campaign</th><th>Grants</th><th>Claimed</th><th class="num">Unused codes</th><th>Status</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody><tr v-for="campaign in list.data.value.items" :key="campaign.campaign_id">
        <td><div class="cell-main"><span>{{ campaign.label || campaign.campaign_id }}</span><span class="mono">{{ campaign.campaign_id }} · v{{ campaign.version }}</span></div></td>
        <td>{{ campaign.lifetime_app_ids.map(id => appName(apps, id)).join(', ') }}</td>
        <td style="min-width:10rem"><div class="stack-sm" style="gap:4px"><span class="tabular">{{ campaign.claimed }} of {{ campaign.capacity }}</span>
          <div class="meter" :data-tone="campaign.claimed >= campaign.capacity ? 'danger' : undefined"><span :style="{ width: (campaign.capacity ? Math.min(100, campaign.claimed / campaign.capacity * 100) : 100) + '%' }" /></div>
          <span v-if="campaign.reconcile_required" class="badge" data-tone="warning">{{ campaign.reconcile_required }} to reconcile</span></div></td>
        <td class="num">{{ campaign.active_codes }}</td>
        <td><StatusBadge :status="campaign.enabled ? 'enabled' : 'paused'" /></td>
        <td class="actions"><span class="row" style="justify-content:flex-end;flex-wrap:nowrap"><button type="button" class="btn btn-secondary btn-sm" @click="openCodes(campaign)">Codes</button><button v-if="canWrite" type="button" class="btn btn-ghost btn-sm" @click="edit(campaign)">Edit</button></span></td>
      </tr></tbody></table></div>
  </StateView>

  <UiDrawer :open="drawer" :title="editing ? 'Edit campaign' : 'New campaign'" description="People who redeem a code at signup get lifetime access to the chosen Apps." :dirty="dirty" :busy="busy" @close="drawer = false">
    <p v-if="errors.form" class="callout" data-tone="danger" role="alert">{{ errors.form }}</p>
    <UiField label="Name" hint="Shown to your team only, for example “Spring welcome 2027”." required :error="errors.label" v-slot="{ id, describedby, invalid }">
      <input :id="id" v-model="form.label" class="input" maxlength="80" :aria-describedby="describedby" :aria-invalid="invalid" autofocus>
    </UiField>
    <UiField label="Campaign ID" :hint="editing ? 'The ID can’t change after creation.' : 'Suggested from the name. Lowercase letters, digits, - and _; 3–64 characters. It can’t be changed later.'" required :error="errors.campaign_id" v-slot="{ id, describedby, invalid }">
      <input :id="id" v-model="form.campaign_id" class="input mono" maxlength="64" :readonly="!!editing" :aria-describedby="describedby" :aria-invalid="invalid || (!!form.campaign_id && !idValid)" @input="idTouched = true">
    </UiField>
    <UiField label="Capacity" hint="Maximum number of accounts that can receive this gift. Set 0 to stop new claims." required :error="errors.capacity" v-slot="{ id, describedby, invalid }">
      <input :id="id" v-model.number="form.capacity" class="input" type="number" min="0" max="1000000" style="max-width:12rem" :aria-describedby="describedby" :aria-invalid="invalid">
    </UiField>
    <label class="switch-row" style="padding-top:0"><span class="switch-row-copy"><strong>Campaign enabled</strong><span>When off, codes for this campaign aren’t accepted. Redemption also needs the deployment setting to be on.</span></span><input v-model="form.enabled" type="checkbox" role="switch" class="switch"></label>
    <UiField label="Lifetime Apps granted" required :error="errors.apps" v-slot="{ id, describedby, invalid }">
      <AppPicker v-model="form.lifetime_app_ids" multiple :apps="apps" :eligible="lifetimeEligible" :input-id="id" :describedby="describedby" :invalid="invalid" />
    </UiField>
    <UiField label="Audit reason" hint="Example: “Launch promotion approved by marketing”." required :error="errors.reason" v-slot="{ id, describedby, invalid }">
      <input :id="id" v-model="form.reason" data-suggest="Registration gift promotion" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid">
    </UiField>
    <template #footer><button type="button" class="btn btn-secondary" :disabled="busy" @click="drawer = false">Cancel</button><button type="button" class="btn btn-primary" :disabled="busy" @click="save"><span v-if="busy" class="spinner" aria-hidden="true" />{{ editing ? 'Save changes' : 'Create campaign' }}</button></template>
  </UiDrawer>

  <UiDrawer :open="!!codesFor" size="lg" :title="'Codes · ' + (codesFor?.label || codesFor?.campaign_id || '')" description="Each code works once. Codes are shown in full only when created." @close="codesFor = null">
    <section v-if="canWrite" class="subtle-box stack">
      <h3 style="font-size:var(--text-md)">Create codes</h3>
      <p v-if="issueErrors.form" class="field-error" role="alert">{{ issueErrors.form }}</p>
      <div class="form-grid">
        <UiField label="How many" hint="1–200 per batch" required :error="issueErrors.count" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.number="issue.count" class="input" type="number" min="1" max="200" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
        <UiField label="Valid until" hint="Up to one year; ends 23:59 UTC" required :error="issueErrors.expires" v-slot="{ id, invalid }"><UiDatePicker :id="id" v-model="issue.expires" label="Codes valid until" required :invalid="invalid" :min="todayInput(1)" :max="todayInput(365)" /></UiField>
      </div>
      <UiField label="Audit reason" required :error="issueErrors.reason" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="issue.reason" data-suggest="Gift codes for a promotion" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      <div><button type="button" class="btn btn-primary" :disabled="busy" @click="issueCodes"><span v-if="busy" class="spinner" aria-hidden="true" />Create codes</button></div>
    </section>
    <section v-if="issued.length" class="callout" data-tone="success" role="region" aria-label="New codes">
      <div class="callout-body"><strong>Copy these {{ issued.length }} codes now</strong><span>They can’t be shown again after you close this panel.</span>
        <pre class="mono" style="max-height:200px;overflow:auto;background:var(--surface);padding:12px;border-radius:8px;margin:8px 0 0" translate="no">{{ issued.join('\n') }}</pre>
        <div class="callout-actions"><button type="button" class="btn btn-secondary btn-sm" @click="copyCodes"><Copy :size="14" aria-hidden="true" />Copy all</button></div></div>
    </section>
    <div v-if="codes === null" class="stack-sm"><span v-for="n in 3" :key="n" class="skeleton" style="height:36px" /></div>
    <p v-else-if="!codes.length" class="muted">No codes created for this campaign yet.</p>
    <div v-else class="table-wrap"><table class="table"><thead><tr><th>Code</th><th>Status</th><th>Created</th><th>Valid until</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody><tr v-for="code in codes" :key="code.code_id"><td class="mono">…{{ code.code_hint ?? '????' }}</td><td><StatusBadge :status="code.state" /></td><td class="nowrap subtle-text">{{ dateTime(code.created_at) }}</td><td class="nowrap">{{ dateOnly(code.expires_at) }}</td>
        <td class="actions"><button v-if="canWrite && ['active', 'scheduled'].includes(code.state)" type="button" class="btn btn-danger-ghost btn-sm" @click="revoke([code.code_id])">Revoke</button><button v-else-if="canWrite && code.state === 'used'" type="button" class="btn btn-danger-ghost btn-sm" @click="revoke([code.code_id], true)">Revoke and withdraw</button></td></tr></tbody></table></div>
    <template #footer>
      <button v-if="canWrite && codes?.some(code => code.state === 'active' || code.state === 'scheduled')" type="button" class="btn btn-danger-ghost" @click="revoke('all')">Revoke all unused codes</button>
      <button type="button" class="btn btn-secondary" @click="codesFor = null">Close</button>
    </template>
  </UiDrawer>
</template>
