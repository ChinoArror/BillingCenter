<script setup lang="ts">
import { useFieldErrors } from '../../lib/forms';
import { computed, onMounted, ref } from 'vue';
import { Gift, HardDrive, LayoutGrid, Plus, RefreshCcw, Sparkles, Gauge, Zap } from '@lucide/vue';
import { adminSend, commandKey, describeError } from '../../lib/admin-api';
import { hasScope } from '../../lib/session';
import { count, dateInputToEpoch, dateOnly, dateTime, resetKindHelp, resetKindLabels, todayInput } from '../../lib/format';
import { personName, resolvePeople } from '../../lib/people';
import { loadApps, loadMeters, appName, type AdminApp, type Meter } from '../../lib/admin-data';
import { useResource } from '../../lib/resource';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiField from '../../components/ui/UiField.vue';
import UiSelect from '../../components/ui/UiSelect.vue';
import UiDatePicker from '../../components/ui/UiDatePicker.vue';
import UserPicker from '../../components/ui/UserPicker.vue';
import AppPicker from '../../components/ui/AppPicker.vue';

type GiftRow = { gift_id: string; target_uuid: string; operator: string; reason: string; state: string; created_at: number; kinds: string[] };
type Component = Record<string, unknown> & { kind: string; state?: string };
const list = useResource<{ items: GiftRow[] }>(() => '/v1/admin/gifts');
const canWrite = computed(() => hasScope('grants:write'));
const apps = ref<AdminApp[]>([]);
const meters = ref<Meter[]>([]);
const filter = ref<'all' | 'fulfilled' | 'attention'>('all');
const open = ref(false);
const step = ref(1);
const busy = ref(false);
const errors = useFieldErrors();
const preview = ref<Component[] | null>(null);
const key = ref('');
const blank = () => ({ user: null as string | null, parts: { apps: false, credits: false, storage: false, cards: false, reset: false, meter: false },
  appIds: [] as string[], credits: null as number | null, creditsExpiry: '', storageAmount: null as number | null, storageUnit: 'GB', storageExpiry: '',
  cardKind: 'session', cardCount: 1, cardExpiry: '', resetKind: 'session', meterKey: '', meterQuantity: null as number | null, reason: '' });
const form = ref(blank());
const kindIcons: Record<string, unknown> = { lifetime_apps: LayoutGrid, credits: Sparkles, storage: HardDrive, reset_cards: RefreshCcw, immediate_reset: Zap, meter: Gauge };
const kindLabels: Record<string, string> = { lifetime_apps: 'Lifetime Apps', credits: 'AI credits', storage: 'Storage', reset_cards: 'Reset cards', immediate_reset: 'Immediate reset', meter: 'Meter units' };
const rows = computed(() => (list.data.value?.items ?? []).filter(row => filter.value === 'all' || (filter.value === 'fulfilled' ? row.state === 'fulfilled' : row.state !== 'fulfilled')));
const lifetimeEligible = (app: AdminApp) => app.access_model !== 'lifetime' ? 'Only lifetime Apps can be gifted' : app.status !== 'active' ? 'App is not active' : true as const;
const activeMeters = computed(() => meters.value.filter(meter => meter.state === 'active'));
const meterOptions = computed(() => activeMeters.value.map(meter => ({ value: meter.app_id + '/' + meter.meter_code, label: meter.display_name, hint: `${appName(apps.value, meter.app_id)} · counted in ${meter.unit}s` })));
const kindOptions = Object.entries(resetKindLabels).map(([value, label]) => ({ value, label, hint: resetKindHelp[value] }));
const dirty = computed(() => open.value && JSON.stringify(form.value) !== JSON.stringify(blank()));
const selectedParts = computed(() => Object.values(form.value.parts).filter(Boolean).length);

const components = computed<Component[]>(() => {
  const f = form.value;
  const out: Component[] = [];
  if (f.parts.apps && f.appIds.length) out.push({ kind: 'lifetime_apps', app_ids: [...f.appIds] });
  if (f.parts.credits && f.credits) out.push({ kind: 'credits', units: f.credits, expires_at: dateInputToEpoch(f.creditsExpiry) });
  if (f.parts.storage && f.storageAmount) out.push({ kind: 'storage', bytes: Math.round(f.storageAmount * (f.storageUnit === 'GB' ? 1024 ** 3 : 1024 ** 2)), expires_at: dateInputToEpoch(f.storageExpiry) });
  if (f.parts.cards) out.push({ kind: 'reset_cards', reset_kind: f.cardKind, count: f.cardCount, expires_at: dateInputToEpoch(f.cardExpiry) });
  if (f.parts.reset) out.push({ kind: 'immediate_reset', reset_kind: f.resetKind });
  if (f.parts.meter && f.meterKey && f.meterQuantity) { const [app_id, meter_code] = f.meterKey.split('/'); out.push({ kind: 'meter', app_id, meter_code, quantity: f.meterQuantity }); }
  return out;
});
function describe(c: Component) {
  switch (c.kind) {
    case 'lifetime_apps': return `Lifetime access to ${(c.app_ids as string[]).map(id => appName(apps.value, id)).join(', ')}`;
    case 'credits': return `${count(c.units as number)} extra AI credits${c.expires_at ? ', expiring ' + dateOnly(c.expires_at as number) : ', no expiry'}`;
    case 'storage': return `${(c.bytes as number) >= 1024 ** 3 ? ((c.bytes as number) / 1024 ** 3).toFixed(1).replace(/\.0$/, '') + ' GB' : Math.round((c.bytes as number) / 1024 ** 2) + ' MB'} extra storage${c.expires_at ? ', until ' + dateOnly(c.expires_at as number) : ', no expiry'}`;
    case 'reset_cards': return `${c.count} × ${resetKindLabels[c.reset_kind as string]} card${(c.count as number) === 1 ? '' : 's'}${c.expires_at ? ', expiring ' + dateOnly(c.expires_at as number) : ''}`;
    case 'immediate_reset': return `${resetKindLabels[c.reset_kind as string]} applied immediately`;
    case 'meter': { const meter = meters.value.find(m => m.app_id === c.app_id && m.meter_code === c.meter_code); return `${count(c.quantity as number)} ${meter?.unit ?? 'unit'}s of ${meter?.display_name ?? c.meter_code}`; }
    default: return c.kind;
  }
}
function validate(target: number) {
  const f = form.value; const e: Record<string, string> = {};
  if (target >= 2 && !f.user) e.user = 'Choose who receives the gift.';
  if (target >= 3) {
    if (!selectedParts.value) e.parts = 'Choose at least one thing to give.';
    if (f.parts.apps && !f.appIds.length) e.apps = 'Choose at least one lifetime App.';
    if (f.parts.credits && !(Number.isSafeInteger(f.credits) && (f.credits ?? 0) > 0)) e.credits = 'Enter a whole number of credits greater than 0.';
    if (f.parts.storage && !((f.storageAmount ?? 0) > 0)) e.storage = 'Enter an amount greater than 0.';
    if (f.parts.cards && !(f.cardCount >= 1 && f.cardCount <= 50)) e.cards = 'Give between 1 and 50 cards.';
    if (f.parts.meter && (!f.meterKey || !(Number.isSafeInteger(f.meterQuantity) && (f.meterQuantity ?? 0) > 0))) e.meter = 'Choose a meter and enter a whole quantity greater than 0.';
  }
  errors.value = e;
  return !Object.keys(e).length;
}
async function next() {
  if (!validate(step.value + 1)) return;
  if (step.value === 2) {
    busy.value = true;
    key.value ||= commandKey('gift');
    const result = await adminSend<{ components: Component[] }>('/v1/admin/gifts', 'POST', { user_uuid: form.value.user, reason: form.value.reason.trim() || 'Preview', command_key: key.value, components: components.value, preview: true });
    busy.value = false;
    if (!result.ok) { errors.value = { parts: describeError(result.code) }; return; }
    preview.value = result.data.components;
  }
  step.value++;
}
async function send() {
  if (form.value.reason.trim().length < 3) { errors.value = { reason: 'Enter an audit reason of at least 3 characters.' }; return; }
  busy.value = true;
  const result = await adminSend<{ state?: string }>('/v1/admin/gifts', 'POST', { user_uuid: form.value.user, reason: form.value.reason.trim(), command_key: key.value, components: components.value, preview: false });
  busy.value = false;
  if (!result.ok) { errors.value = { reason: describeError(result.code) }; toast('The gift was not sent. ' + describeError(result.code), 'error'); return; }
  toast(result.data.state === 'fulfilled' ? `Gift delivered to ${personName(form.value.user)}.` : 'Gift recorded. Some parts are still being delivered and will retry automatically.', result.data.state === 'fulfilled' ? 'success' : 'info');
  open.value = false;
  await list.load();
}
function start() { form.value = blank(); step.value = 1; preview.value = null; key.value = ''; errors.value = {}; open.value = true; }
async function retry(id: string) {
  const result = await adminSend('/v1/admin/gifts/' + id + '/retry', 'POST', {});
  if (result.ok) toast('Retry finished.'); else toast(describeError(result.code), 'error');
  await list.load();
}
onMounted(async () => {
  await list.load();
  resolvePeople((list.data.value?.items ?? []).map(row => row.target_uuid));
  const [appList, meterList] = await Promise.allSettled([loadApps(), canWrite.value ? loadMeters() : Promise.resolve([])]);
  if (appList.status === 'fulfilled') apps.value = appList.value;
  if (meterList.status === 'fulfilled') meters.value = meterList.value;
  const user = new URLSearchParams(location.search).get('user');
  if (user && canWrite.value) { start(); form.value.user = user; resolvePeople([user]); }
});
</script>

<template>
  <PageHeader title="Gifts" description="Give lifetime Apps, AI credits, storage, reset cards or meter units. Gifts use the same delivery engine as purchases and each part is applied once.">
    <button v-if="canWrite" type="button" class="btn btn-primary" @click="start"><Plus :size="16" aria-hidden="true" />Send a gift</button>
  </PageHeader>
  <div class="toolbar"><div class="segmented" role="group" aria-label="Filter gifts">
    <button type="button" :aria-pressed="filter === 'all'" @click="filter = 'all'">All</button>
    <button type="button" :aria-pressed="filter === 'fulfilled'" @click="filter = 'fulfilled'">Delivered</button>
    <button type="button" :aria-pressed="filter === 'attention'" @click="filter = 'attention'">Needs attention</button>
  </div></div>
  <StateView :state="list.state.value" :error="list.error.value" :has-data="!!list.data.value" label="gifts" @retry="list.load">
    <EmptyState v-if="!list.data.value?.items.length" :icon="Gift" title="No gifts sent yet" description="Gifts you send appear here with what they contained and whether every part was delivered.">
      <button v-if="canWrite" type="button" class="btn btn-primary" @click="start">Send the first gift</button>
    </EmptyState>
    <EmptyState v-else-if="!rows.length" title="No gifts in this view" />
    <div v-else class="table-wrap"><table class="table">
      <thead><tr><th>Recipient</th><th>Contents</th><th>Reason</th><th>Sent by</th><th>Date</th><th>Status</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody><tr v-for="gift in rows" :key="gift.gift_id">
        <td><a :href="'/dash/users?user=' + encodeURIComponent(gift.target_uuid)">{{ personName(gift.target_uuid) }}</a></td>
        <td><span class="row" style="gap:4px"><span v-for="kind in gift.kinds" :key="kind" class="badge"><component :is="kindIcons[kind]" :size="12" aria-hidden="true" />{{ kindLabels[kind] ?? kind }}</span></span></td>
        <td class="truncate" style="max-width:16rem" :title="gift.reason">{{ gift.reason }}</td>
        <td>{{ personName(gift.operator) }}</td><td class="nowrap subtle-text">{{ dateTime(gift.created_at) }}</td>
        <td><StatusBadge :status="gift.state" /></td>
        <td class="actions"><button v-if="canWrite && gift.state !== 'fulfilled'" type="button" class="btn btn-secondary btn-sm" @click="retry(gift.gift_id)">Retry</button></td>
      </tr></tbody></table></div>
  </StateView>

  <UiDrawer :open="open" size="lg" title="Send a gift" description="Choose a person, what to give, then review before sending." :dirty="dirty" :busy="busy" @close="open = false">
    <template #steps><ol class="drawer-steps" style="list-style:none;margin:0">
      <li v-for="(label, index) in ['Recipient', 'What to give', 'Review and send']" :key="label" class="step" :aria-current="step === index + 1 ? 'step' : undefined" :data-done="step > index + 1"><span class="step-num">{{ index + 1 }}</span>{{ label }}</li>
    </ol></template>
    <template v-if="step === 1">
      <UiField label="Recipient" hint="Search by name, email, username or paste the user ID from AuthCenter." required :error="errors.user" v-slot="{ id, describedby, invalid }">
        <UserPicker v-model="form.user" :input-id="id" :describedby="describedby" :invalid="invalid" />
      </UiField>
    </template>
    <template v-else-if="step === 2">
      <p v-if="errors.parts" class="field-error" role="alert">{{ errors.parts }}</p>
      <section class="form-section">
        <label class="check"><input v-model="form.parts.apps" type="checkbox"><span class="check-copy"><strong>Lifetime Apps</strong><small>Permanent access, as if purchased. Apps the person already owns are skipped.</small></span></label>
        <UiField v-if="form.parts.apps" label="Apps" required :error="errors.apps" v-slot="{ id, describedby, invalid }">
          <AppPicker v-model="form.appIds" multiple :apps="apps" :eligible="lifetimeEligible" :input-id="id" :describedby="describedby" :invalid="invalid" />
        </UiField>
      </section>
      <section class="form-section">
        <label class="check"><input v-model="form.parts.credits" type="checkbox"><span class="check-copy"><strong>Extra AI credits</strong><small>Separate from plan allowances; plan resets never clear them.</small></span></label>
        <div v-if="form.parts.credits" class="form-grid">
          <UiField label="Credits" hint="Whole number, for example 1000." required :error="errors.credits" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.number="form.credits" class="input" type="number" min="1" step="1" inputmode="numeric" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
          <UiField label="Expires on" hint="Leave empty for no expiry. Ends at 23:59 UTC." optional v-slot="{ id }"><UiDatePicker :id="id" v-model="form.creditsExpiry" label="Credits expire on" :min="todayInput(1)" /></UiField>
        </div>
      </section>
      <section class="form-section">
        <label class="check"><input v-model="form.parts.storage" type="checkbox"><span class="check-copy"><strong>Extra storage</strong><small>Added to the person’s shared storage limit across Apps.</small></span></label>
        <div v-if="form.parts.storage" class="form-grid">
          <UiField label="Amount" required :error="errors.storage" v-slot="{ id, describedby, invalid }"><div class="input-affix"><input :id="id" v-model.number="form.storageAmount" class="input" type="number" min="1" step="any" :aria-describedby="describedby" :aria-invalid="invalid">
            <UiSelect v-model="form.storageUnit" :options="[{ value: 'MB', label: 'MB' }, { value: 'GB', label: 'GB' }]" label="Unit" style="width:84px" /></div></UiField>
          <UiField label="Until" hint="Leave empty to keep it permanently." optional v-slot="{ id }"><UiDatePicker :id="id" v-model="form.storageExpiry" label="Storage until" :min="todayInput(1)" /></UiField>
        </div>
      </section>
      <section class="form-section">
        <label class="check"><input v-model="form.parts.cards" type="checkbox"><span class="check-copy"><strong>Reset cards</strong><small>The person decides when to use them from their Reset cards page.</small></span></label>
        <div v-if="form.parts.cards" class="form-grid">
          <UiField label="Card type" required v-slot="{ id }"><UiSelect :id="id" v-model="form.cardKind" :options="kindOptions" label="Card type" /></UiField>
          <UiField label="Number of cards" hint="1–50" required :error="errors.cards" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.number="form.cardCount" class="input" type="number" min="1" max="50" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
          <UiField label="Expires on" optional v-slot="{ id }"><UiDatePicker :id="id" v-model="form.cardExpiry" label="Cards expire on" :min="todayInput(1)" /></UiField>
        </div>
      </section>
      <section class="form-section">
        <label class="check"><input v-model="form.parts.reset" type="checkbox"><span class="check-copy"><strong>Reset usage now</strong><small>Applied immediately. Does nothing if there is no recorded usage.</small></span></label>
        <UiField v-if="form.parts.reset" label="Window" required v-slot="{ id }"><UiSelect :id="id" v-model="form.resetKind" :options="kindOptions" label="Window to reset" /></UiField>
      </section>
      <section class="form-section">
        <label class="check"><input v-model="form.parts.meter" type="checkbox" :disabled="!activeMeters.length"><span class="check-copy"><strong>Meter units</strong><small>{{ activeMeters.length ? 'Adds to an App resource balance, such as exports.' : 'No active meters are defined. Create one under Meters first.' }}</small></span></label>
        <div v-if="form.parts.meter" class="form-grid">
          <UiField label="Meter" required v-slot="{ id }"><UiSelect :id="id" v-model="form.meterKey" :options="meterOptions" placeholder="Choose a meter" label="Meter" /></UiField>
          <UiField label="Quantity" required :error="errors.meter" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.number="form.meterQuantity" class="input" type="number" min="1" step="1" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
        </div>
      </section>
    </template>
    <template v-else>
      <div class="subtle-box stack-sm">
        <div class="kv-row"><span>Recipient</span><strong>{{ personName(form.user) }}</strong></div>
        <div v-for="(item, index) in preview ?? components" :key="index" class="kv-row"><span>{{ kindLabels[item.kind] }}</span><span style="text-align:right">{{ describe(item) }}<template v-if="item.state === 'no_op'"> <span class="badge">No change — already has it</span></template></span></div>
      </div>
      <p class="subtle-text">This is the server’s preview of what will happen. Parts marked “No change” are recorded but don’t alter anything.</p>
      <UiField label="Audit reason" hint="Why this gift is being sent. Example: “Compensation for the 3 Dec outage, ticket 4821”." required :error="errors.reason" v-slot="{ id, describedby, invalid }">
        <textarea :id="id" v-model="form.reason" data-suggest="Goodwill gift from Aryuki support" class="textarea" rows="3" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid" />
      </UiField>
    </template>
    <template #footer>
      <span class="foot-note">Step {{ step }} of 3</span>
      <button v-if="step > 1" type="button" class="btn btn-secondary" :disabled="busy" @click="step--">Back</button>
      <button v-if="step < 3" type="button" class="btn btn-primary" :disabled="busy" @click="next"><span v-if="busy" class="spinner" aria-hidden="true" />{{ step === 2 ? 'Review' : 'Continue' }}</button>
      <button v-else type="button" class="btn btn-primary" :disabled="busy" @click="send"><span v-if="busy" class="spinner" aria-hidden="true" />Send gift</button>
    </template>
  </UiDrawer>
</template>
