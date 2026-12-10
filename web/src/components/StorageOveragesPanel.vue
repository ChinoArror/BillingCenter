<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { AlertOctagon, CheckCircle2 } from '@lucide/vue';
import { adminGet, adminSend, describeError } from '../lib/admin-api';
import { askReason } from '../lib/confirm';
import { bytes, dateOnly } from '../lib/format';
import { personName, resolvePeople } from '../lib/people';
import { hasScope } from '../lib/session';
import { toast } from '../lib/toast';
import StatusBadge from './ui/StatusBadge.vue';
import UiField from './ui/UiField.vue';

// People whose stored data is above their storage limit: deadline, extension, and the deletion order (owner decision)
// that turns on removal after the deadline.
type Overage = { user_uuid: string; state: 'over' | 'removing' | 'resolved'; started_at: number; deadline_at: number; used_bytes: number; limit_bytes: number;
  removals: number; extended_by: string | null; extend_reason: string | null; resolved_at: number | null };
type Settings = { deletion_order: 'newest' | 'oldest' | 'largest' | null; grace_days: number; updated_at: number | null };
const data = ref<{ items: Overage[]; settings: Settings } | null>(null);
const loadError = ref('');
const canWrite = computed(() => hasScope('grants:write'));
const order = ref<'' | 'newest' | 'oldest' | 'largest'>('');
const grace = ref(30);
const reason = ref('');
const error = ref('');
const busy = ref(false);
const active = computed(() => (data.value?.items ?? []).filter(item => item.state !== 'resolved'));
const orderLabels = { newest: 'Newest files first', oldest: 'Oldest files first', largest: 'Largest files first' } as const;

async function load() {
  const result = await adminGet<{ items: Overage[]; settings: Settings }>('/v1/admin/storage-overages');
  if (!result.ok) { loadError.value = describeError(result.code); return; }
  data.value = result.data; order.value = result.data.settings.deletion_order ?? ''; grace.value = result.data.settings.grace_days; loadError.value = '';
  await resolvePeople(result.data.items.map(item => item.user_uuid));
}
async function saveSettings() {
  error.value = '';
  if (reason.value.trim().length < 3) { error.value = 'Enter an audit reason of at least 3 characters.'; return; }
  if (!(Number.isInteger(grace.value) && grace.value >= 1 && grace.value <= 365)) { error.value = 'Enter 1–365 days.'; return; }
  busy.value = true;
  const result = await adminSend<{ items: Overage[]; settings: Settings }>('/v1/admin/storage-overages/settings', 'POST', { deletion_order: order.value || null, grace_days: grace.value, reason: reason.value.trim() });
  busy.value = false;
  if (!result.ok) { error.value = describeError(result.code); return; }
  data.value = result.data; reason.value = '';
  toast(result.data.settings.deletion_order ? 'Saved. Files above the limit are removed after the deadline in this order.' : 'Saved. Nothing is removed until a deletion order is chosen.');
}
async function extend(item: Overage) {
  const why = await askReason(`Give ${personName(item.user_uuid)} more time. Removal in progress stops and they are told the new date.`, { title: 'Extend by 14 days', confirmLabel: 'Extend', suggestion: 'More time agreed with the customer' });
  if (!why) return;
  const result = await adminSend<{ deadline_at: number }>(`/v1/admin/storage-overages/${item.user_uuid}/extend`, 'POST', { days: 14, reason: why });
  if (!result.ok) { toast(describeError(result.code), 'error'); return; }
  toast(`New deadline: ${dateOnly(result.data.deadline_at)}.`); await load();
}
onMounted(load);
</script>

<template>
  <section class="panel" aria-labelledby="overage-title" style="margin-bottom:24px">
    <div class="panel-head"><div><h2 id="overage-title">Storage over the limit</h2>
      <p>People whose stored data is above their storage limit. They see a red notice, are emailed at the start and 7 days and 1 day before the deadline, and uploads are paused. After the deadline the Apps are asked to remove files above the limit, in the order below. <a href="/user/docs/en/admin.html#storage-over-limit">Learn more</a></p></div>
      <StatusBadge v-if="data" :status="active.length ? 'failed' : 'active'" :label="active.length ? active.length + ' over the limit' : 'Nobody over the limit'" /></div>
    <p v-if="loadError" class="callout" data-tone="danger" role="alert">{{ loadError }} <button type="button" class="link-button" @click="load">Try again</button></p>
    <template v-else-if="data">
      <div v-if="!data.settings.deletion_order" class="callout" data-tone="warning"><AlertOctagon :size="18" aria-hidden="true" /><div class="callout-body">
        <strong>Removal is off until a deletion order is chosen</strong><span>Notices and paused uploads still apply. Choose the order below (owner decision).</span></div></div>
      <div v-if="!active.length" class="panel-body row" style="color:var(--success)"><CheckCircle2 :size="18" aria-hidden="true" />Nobody is over their storage limit.</div>
      <div v-else class="table-wrap flush"><table class="table">
        <thead><tr><th>Person</th><th class="num">Using</th><th class="num">Limit</th><th>Deadline</th><th>Status</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="item in active" :key="item.user_uuid">
          <td><div class="cell-main"><strong>{{ personName(item.user_uuid) }}</strong><span class="mono subtle-text">{{ item.user_uuid }}</span></div></td>
          <td class="num tabular" style="color:var(--danger)">{{ bytes(item.used_bytes) }}</td>
          <td class="num tabular">{{ bytes(item.limit_bytes) }}</td>
          <td>{{ dateOnly(item.deadline_at) }}<span v-if="item.extended_by" class="subtle-text" style="display:block">Extended: {{ item.extend_reason }}</span></td>
          <td><StatusBadge :status="item.state === 'removing' ? 'failed' : 'pending'" :label="item.state === 'removing' ? item.removals + ' files being removed' : 'Over the limit'" /></td>
          <td class="actions"><button v-if="canWrite" type="button" class="btn btn-secondary btn-sm" :aria-label="'Extend deadline for ' + personName(item.user_uuid)" @click="extend(item)">Extend</button></td>
        </tr></tbody></table></div>
      <div class="panel-body overage-settings">
        <UiField label="When removing, delete" hint="Owner decision. Files are chosen in this order only until the person is back under the limit." v-slot="{ id }">
          <select :id="id" v-model="order" class="input" :disabled="!canWrite">
            <option value="">Not chosen (removal off)</option>
            <option v-for="(label, key) in orderLabels" :key="key" :value="key">{{ label }}</option>
          </select>
        </UiField>
        <UiField label="Days before removal" hint="From the day someone goes over the limit. Applies to new cases." v-slot="{ id }"><input :id="id" v-model.number="grace" class="input" type="number" min="1" max="365" :disabled="!canWrite"></UiField>
        <UiField v-if="canWrite" label="Audit reason" :error="error" v-slot="{ id }"><textarea :id="id" v-model="reason" data-suggest="Storage removal settings" class="textarea" rows="2" maxlength="300" /></UiField>
        <div v-if="canWrite"><button type="button" class="btn btn-primary btn-sm" :disabled="busy" @click="saveSettings"><span v-if="busy" class="spinner" aria-hidden="true" />Save</button></div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.overage-settings { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: var(--space-4, 16px); align-items: end; border-top: 1px solid var(--border); }
</style>
