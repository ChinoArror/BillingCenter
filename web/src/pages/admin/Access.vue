<script setup lang="ts">
import { verifyItsYou } from '../../lib/reauth';
import { useFieldErrors } from '../../lib/forms';
import { computed, onMounted, ref } from 'vue';
import { Plus, ShieldCheck } from '@lucide/vue';
import { describeError } from '../../lib/admin-api';
import { askReason } from '../../lib/confirm';
import { accountOrigin } from '../../lib/session';
import { dateTime } from '../../lib/format';
import { personName, personSub, resolvePeople } from '../../lib/people';
import { toast } from '../../lib/toast';
import type { EntityOption } from '../../components/ui/EntityPicker.vue';
import PageHeader from '../../components/ui/PageHeader.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiField from '../../components/ui/UiField.vue';
import UserPicker from '../../components/ui/UserPicker.vue';
import OwnerAllowancePanel from '../../components/OwnerAllowancePanel.vue';

// Owner only. Permissions are granted per person and area; the Owner account itself is protected.
type Grant = { user_uuid: string; scope: string; granted_at: number; revoked_at: number | null };
const scopes = [
  { id: 'operations:read', label: 'Operations', hint: 'View orders, users, gifts, Apps, reconciliation, audit log and system health.' },
  { id: 'grants:write', label: 'Gifts and resets', hint: 'Send gifts, issue or revoke reset cards, manage meters and registration campaigns.' },
  { id: 'catalog:write', label: 'Catalog', hint: 'Manage products, store presentation and subscription plans. Changing prices stays Owner-only.' },
  { id: 'payments:refund', label: 'Refunds', hint: 'Issue refunds and view disputes. Each refund needs a recent sign-in.' },
  { id: 'storage:admin', label: 'Storage', hint: 'Edit storage policies and see storage usage.' },
];
const grants = ref<Grant[] | null>(null);
const error = ref('');
const open = ref(false);
const person = ref<string | null>(null);
const chosen = ref<string[]>([]);
const reason = ref('');
const errors = useFieldErrors();
const busy = ref(false);
const rows = computed(() => {
  const map = new Map<string, Grant[]>();
  for (const grant of grants.value ?? []) map.set(grant.user_uuid, [...(map.get(grant.user_uuid) ?? []), grant]);
  return [...map.entries()].map(([uuid, list]) => ({ uuid, active: list.filter(g => g.revoked_at === null) }));
});
const label = (scope: string) => scopes.find(s => s.id === scope)?.label ?? scope;
const activeFor = (uuid: string | null) => (grants.value ?? []).filter(g => g.user_uuid === uuid && g.revoked_at === null).map(g => g.scope);
async function load() {
  try {
    const response = await fetch('/v1/admin/access', { credentials: 'same-origin', signal: AbortSignal.timeout(8000) });
    const body = await response.json();
    if (!response.ok) throw new Error(describeError(body.code));
    grants.value = body.items; resolvePeople(body.items.map((g: Grant) => g.user_uuid));
  } catch (e) { error.value = (e as Error).message; }
}
async function put(user: string, scope: string, enabled: boolean, why: string) {
  const response = await fetch('/v1/admin/access', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user_uuid: user, scope, enabled, reason: why }), signal: AbortSignal.timeout(8000) });
  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (body.code === 'recent_login_required' && await verifyItsYou()) return put(user, scope, enabled, why);
  return describeError(body.code ?? 'request_failed');
}
function start(user: string | null = null) { person.value = user; reason.value = ''; errors.value = {}; chosen.value = activeFor(user); open.value = true; }
function picked(option: EntityOption | null) { chosen.value = activeFor(option?.id ?? null); }
async function save() {
  const e: Record<string, string> = {};
  if (!person.value) e.person = 'Choose the person.';
  if (reason.value.trim().length < 3) e.reason = 'Enter an audit reason of at least 3 characters.';
  errors.value = e; if (Object.keys(e).length) return;
  const current = new Set(activeFor(person.value));
  const changes = scopes.filter(s => chosen.value.includes(s.id) !== current.has(s.id));
  if (!changes.length) { errors.value = { scopes: 'Nothing has changed.' }; return; }
  busy.value = true;
  for (const scope of changes) {
    const failure = await put(person.value!, scope.id, chosen.value.includes(scope.id), reason.value.trim());
    if (failure) { busy.value = false; errors.value = { reason: failure }; await load(); return; }
  }
  busy.value = false;
  toast(`Permissions updated for ${personName(person.value)}.`);
  open.value = false; await load();
}
async function revoke(user: string, scope: string) {
  const why = await askReason(`${personName(user)} loses the ${label(scope)} permission immediately.`, { title: 'Revoke this permission?', confirmLabel: 'Revoke', tone: 'danger', suggestion: 'No longer needs this permission' });
  if (!why) return;
  const failure = await put(user, scope, false, why);
  if (failure) toast(failure, 'error'); else toast('Permission revoked.');
  await load();
}
onMounted(load);
</script>

<template>
  <PageHeader title="Administrator access" description="Who can manage Billing and what they can do. Granting and revoking need a sign-in from the last 5 minutes.">
    <button type="button" class="btn btn-primary" @click="start()"><Plus :size="16" aria-hidden="true" />Grant permissions</button>
  </PageHeader>
  <section class="panel"><div class="panel-body row-between"><span class="row"><ShieldCheck :size="18" aria-hidden="true" style="color:var(--success)" /><span><strong>Platform Owner</strong> · every permission · protected and can’t be changed here</span></span><a class="subtle-text" :href="accountOrigin + '/dash?tab=my-security'">Owner sign-in security</a></div></section>
  <OwnerAllowancePanel />
  <p v-if="error" class="callout" data-tone="danger" role="alert">{{ error }}</p>
  <div v-else-if="grants === null" class="stack-sm"><span v-for="n in 2" :key="n" class="skeleton" style="height:56px" /></div>
  <EmptyState v-else-if="!rows.length" :icon="ShieldCheck" title="No other administrators" description="Grant specific permissions to people who help run Billing." />
  <div v-else class="table-wrap"><table class="table"><thead><tr><th>Person</th><th>Permissions</th><th>Last granted</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
    <tbody><tr v-for="row in rows" :key="row.uuid">
      <td><div class="cell-main"><span>{{ personName(row.uuid) }}</span><span>{{ personSub(row.uuid) }}</span></div></td>
      <td><span v-if="!row.active.length" class="subtle-text">None (all revoked)</span><span class="chips"><span v-for="grant in row.active" :key="grant.scope" class="chip">{{ label(grant.scope) }}<button type="button" :aria-label="'Revoke ' + label(grant.scope) + ' from ' + personName(row.uuid)" @click="revoke(row.uuid, grant.scope)">×</button></span></span></td>
      <td class="subtle-text nowrap">{{ row.active.length ? dateTime(Math.max(...row.active.map(g => g.granted_at))) : '—' }}</td>
      <td class="actions"><button type="button" class="btn btn-secondary btn-sm" @click="start(row.uuid)">Edit</button></td>
    </tr></tbody></table></div>

  <UiDrawer :open="open" title="Grant permissions" description="Choose a person and the areas they can manage. Changes apply on their next request." :busy="busy" @close="open = false">
    <UiField label="Person" required :error="errors.person" v-slot="{ id, describedby, invalid }"><UserPicker v-model="person" :unavailable="{ admin: 'The Owner already has every permission' }" :input-id="id" :describedby="describedby" :invalid="invalid" @pick="picked" /></UiField>
    <fieldset class="stack-sm"><legend>Permissions</legend>
      <label v-for="scope in scopes" :key="scope.id" class="option-card check"><input v-model="chosen" type="checkbox" :value="scope.id"><span class="check-copy"><strong>{{ scope.label }}</strong><small>{{ scope.hint }}</small></span></label>
      <span v-if="errors.scopes" class="field-error" role="alert">{{ errors.scopes }}</span></fieldset>
    <UiField label="Audit reason" hint="Example: “Joins the support team”." required :error="errors.reason" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="reason" data-suggest="Permission change approved by the Owner" class="input" maxlength="220" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
    <template #footer><span class="foot-note">Needs a recent sign-in</span><button type="button" class="btn btn-secondary" :disabled="busy" @click="open = false">Cancel</button><button type="button" class="btn btn-primary" :disabled="busy" @click="save"><span v-if="busy" class="spinner" aria-hidden="true" />Save permissions</button></template>
  </UiDrawer>
</template>
