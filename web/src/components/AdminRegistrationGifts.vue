<script setup lang="ts">
import { askReason } from '../lib/confirm';
import UiDatePicker from './ui/UiDatePicker.vue';
import { computed, onMounted, ref } from 'vue';
import { adminGet, adminSend, dateInputToEpoch, describeError, formatEpoch } from '../lib/admin-api';

type Campaign = { campaign_id: string; label: string | null; version: number; capacity: number; enabled: boolean; lifetime_app_ids: string[];
  claimed: number; fulfilled: number; reconcile_required: number; active_codes: number; updated_at: number | null };
type Code = { code_id: string; code_hint: string | null; state: string; not_before: number; expires_at: number; created_at: number | null };
type App = { app_id: string; access_model: string; status: string };

const props = defineProps<{ canWrite: boolean }>();
const campaigns = ref<Campaign[] | null>(null);
const enabledFlag = ref(false);
const apps = ref<App[]>([]);
const error = ref('');
const message = ref('');
const busy = ref(false);
const blank = () => ({ campaign_id: '', label: '', capacity: 100, enabled: true, lifetime_app_ids: [] as string[], reason: '', expected_version: 0 });
const form = ref(blank());
const selected = ref<Campaign | null>(null);
const codes = ref<Code[]>([]);
const issued = ref<string[]>([]);
const issue = ref({ count: 10, expires: '', reason: '' });
const lifetimeApps = computed(() => apps.value.filter(app => app.access_model === 'lifetime' && app.status === 'active' && app.app_id !== 'billing'));
const stateLabels: Record<string, string> = { active: 'Active', used: 'Used', revoked: 'Revoked', expired: 'Expired', scheduled: 'Scheduled' };
const giftErrors: Record<string, string> = {
  invalid_campaign_id: 'Use 3–64 lowercase letters, digits, hyphens or underscores for the campaign ID.',
  invalid_gift_apps: 'Choose between 1 and 32 lifetime Apps.',
  campaign_version_conflict: 'This campaign changed in the meantime. Reload and review it again.',
  audit_reason_required: 'Enter an audit reason of at least three characters.',
  invalid_code_window: 'Choose an expiry date in the future, at most one year ahead.',
  invalid_code_count: 'Issue between 1 and 200 codes at a time.',
};
const explain = (code: string) => giftErrors[code] ?? describeError(code);

async function load() {
  const [list, appList] = await Promise.all([
    adminGet<{ items: Campaign[]; signup_gifts_enabled: boolean }>('/v1/admin/registration-gifts'),
    adminGet<{ items: App[] }>('/v1/admin/apps'),
  ]);
  if (list.ok) { campaigns.value = list.data.items; enabledFlag.value = list.data.signup_gifts_enabled; } else error.value = describeError(list.code);
  if (appList.ok) apps.value = appList.data.items;
}

function edit(campaign: Campaign) {
  form.value = { campaign_id: campaign.campaign_id, label: campaign.label ?? '', capacity: campaign.capacity, enabled: campaign.enabled,
    lifetime_app_ids: [...campaign.lifetime_app_ids], reason: '', expected_version: campaign.version };
  message.value = '';
}

async function save() {
  busy.value = true;
  const result = await adminSend<{ version: number }>('/v1/admin/registration-gifts', 'POST', form.value);
  busy.value = false;
  if (!result.ok) { message.value = explain(result.code); return; }
  message.value = `Campaign saved (version ${result.data.version}).`;
  form.value = blank();
  await load();
}

async function open(campaign: Campaign) {
  selected.value = campaign;
  issued.value = [];
  const result = await adminGet<{ items: Code[] }>(`/v1/admin/registration-gifts/${campaign.campaign_id}/codes`);
  codes.value = result.ok ? result.data.items : [];
}

async function issueCodes() {
  if (!selected.value) return;
  const expiresAt = dateInputToEpoch(issue.value.expires);
  if (!expiresAt) { message.value = explain('invalid_code_window'); return; }
  busy.value = true;
  const result = await adminSend<{ codes: string[] }>(`/v1/admin/registration-gifts/${selected.value.campaign_id}/codes`, 'POST',
    { count: issue.value.count, expires_at: expiresAt, reason: issue.value.reason });
  busy.value = false;
  if (!result.ok) { message.value = explain(result.code); return; }
  issue.value.reason = '';
  await open(selected.value);
  issued.value = result.data.codes; // set after open(), which clears the one-time panel
  await load();
}

async function revoke(ids: string[] | 'all') {
  if (!selected.value) return;
  const reason = await askReason(ids === 'all' ? 'Every unused code in this campaign stops working. Redeemed codes are not affected.' : 'This code can no longer be redeemed.',
    { title: ids === 'all' ? 'Revoke all unused codes?' : 'Revoke this code?', confirmLabel: 'Revoke', tone: 'danger' });
  if (!reason) return;
  const result = await adminSend<{ revoked: number }>(`/v1/admin/registration-gifts/${selected.value.campaign_id}/codes/revoke`, 'POST',
    ids === 'all' ? { all_active: true, reason } : { code_ids: ids, reason });
  message.value = result.ok ? `${result.data.revoked} code(s) revoked.` : explain(result.code);
  await open(selected.value);
  await load();
}

async function copyCodes() {
  await navigator.clipboard.writeText(issued.value.join('\n'));
  message.value = 'Codes copied to the clipboard.';
}
onMounted(load);
</script>

<template>
  <section class="section-stack">
    <article class="ui-card section-stack" aria-labelledby="reg-gifts-heading">
      <h2 id="reg-gifts-heading">Registration gifts</h2>
      <p class="muted">New accounts can redeem a one-time campaign code while signing up in AuthCenter to receive lifetime access to selected Apps. Each code works once; capacity caps the total number of gifts.</p>
      <p v-if="!enabledFlag" class="muted" role="note">Signup gift redemption is currently turned off for this deployment. Campaigns and codes can be prepared, but codes are not accepted at signup until it is enabled.</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!campaigns" role="status">Loading campaigns…</p>
      <div v-else-if="campaigns.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>Campaign</th><th>Apps</th><th>Claimed / capacity</th><th>Fulfilled</th><th>Unused codes</th><th>Status</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody><tr v-for="campaign in campaigns" :key="campaign.campaign_id">
            <td>{{ campaign.label || campaign.campaign_id }} <small class="muted">({{ campaign.campaign_id }}, v{{ campaign.version }})</small></td>
            <td>{{ campaign.lifetime_app_ids.join(', ') }}</td>
            <td>{{ campaign.claimed }} / {{ campaign.capacity }}</td>
            <td>{{ campaign.fulfilled }}<small v-if="campaign.reconcile_required" class="muted"> · {{ campaign.reconcile_required }} need review</small></td>
            <td>{{ campaign.active_codes }}</td>
            <td><span class="status-pill" :class="campaign.enabled ? 'status-pill--success' : 'status-pill--primary'">{{ campaign.enabled ? 'Enabled' : 'Paused' }}</span></td>
            <td class="row-actions">
              <button class="ui-button-ghost" type="button" @click="open(campaign)">Codes</button>
              <button v-if="props.canWrite" class="ui-button-ghost" type="button" @click="edit(campaign)">Edit</button>
            </td>
          </tr></tbody></table>
      </div>
      <p v-else class="muted">No campaigns yet.</p>
      <p v-if="message" role="status">{{ message }}</p>
    </article>

    <form v-if="props.canWrite" class="ui-card section-stack" aria-labelledby="campaign-form" @submit.prevent="save">
      <h2 id="campaign-form">{{ form.expected_version ? 'Edit campaign' : 'New campaign' }}</h2>
      <div class="admin-grid">
        <label>Campaign ID <input v-model="form.campaign_id" class="ui-input" required pattern="[a-z0-9][a-z0-9_\-]{2,63}" :readonly="Boolean(form.expected_version)"></label>
        <label>Name <input v-model="form.label" class="ui-input" maxlength="80"></label>
        <label>Capacity <input v-model.number="form.capacity" class="ui-input" type="number" min="0" max="1000000" required></label>
        <label class="check-row"><input v-model="form.enabled" type="checkbox" role="switch"> Enabled</label>
      </div>
      <fieldset>
        <legend>Lifetime Apps granted</legend>
        <p v-if="!lifetimeApps.length" class="muted">No active lifetime Apps are registered.</p>
        <label v-for="app in lifetimeApps" :key="app.app_id" class="chip"><input v-model="form.lifetime_app_ids" type="checkbox" :value="app.app_id"> {{ app.app_id }}</label>
      </fieldset>
      <label>Audit reason <input v-model="form.reason" class="ui-input" required minlength="3" maxlength="300"></label>
      <div class="inline-form">
        <button class="ui-button-primary" type="submit" :disabled="busy || !form.lifetime_app_ids.length">Save campaign</button>
        <button v-if="form.expected_version" class="ui-button-ghost" type="button" @click="form = blank()">Cancel</button>
      </div>
    </form>

    <article v-if="selected" class="ui-card section-stack" aria-labelledby="codes-heading">
      <h2 id="codes-heading">Codes for {{ selected.label || selected.campaign_id }}</h2>
      <form v-if="props.canWrite" class="section-stack" @submit.prevent="issueCodes">
        <div class="admin-grid">
          <label>Number of codes <input v-model.number="issue.count" class="ui-input" type="number" min="1" max="200" required></label>
          <label><span>Expires on</span> <UiDatePicker v-model="issue.expires" label="Expires on" required :min="new Date().toISOString().slice(0, 10)" /></label>
        </div>
        <label>Audit reason <input v-model="issue.reason" class="ui-input" required minlength="3" maxlength="300"></label>
        <button class="ui-button-primary" type="submit" :disabled="busy">Issue codes</button>
      </form>
      <div v-if="issued.length" class="ui-card-subtle section-stack" role="region" aria-label="New codes">
        <p><strong>Copy these codes now.</strong> They are shown only once and cannot be retrieved later.</p>
        <ul class="plain-list" translate="no"><li v-for="code in issued" :key="code"><code>{{ code }}</code></li></ul>
        <button class="ui-button-secondary" type="button" @click="copyCodes">Copy all</button>
      </div>
      <div v-if="codes.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>Code</th><th>Status</th><th>Valid from</th><th>Expires</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody><tr v-for="code in codes" :key="code.code_id">
            <td><code>…{{ code.code_hint ?? '????' }}</code></td>
            <td>{{ stateLabels[code.state] ?? code.state }}</td>
            <td>{{ formatEpoch(code.not_before) }}</td><td>{{ formatEpoch(code.expires_at) }}</td>
            <td><button v-if="props.canWrite && ['active', 'scheduled'].includes(code.state)" class="ui-button-ghost" type="button" @click="revoke([code.code_id])">Revoke</button></td>
          </tr></tbody></table>
      </div>
      <p v-else class="muted">No codes issued for this campaign.</p>
      <button v-if="props.canWrite && codes.some(code => code.state === 'active' || code.state === 'scheduled')" class="ui-button-ghost" type="button" @click="revoke('all')">Revoke all unused codes</button>
    </article>
  </section>
</template>
