<script setup lang="ts">
import { useFieldErrors } from '../../lib/forms';
import { computed, onMounted, ref, watch } from 'vue';
import { CircleDollarSign, Info, Plus } from '@lucide/vue';
import { adminGet, adminSend, describeError } from '../../lib/admin-api';
import { askReason } from '../../lib/confirm';
import { hasScope, isOwner } from '../../lib/session';
import { dateTime, moneyExact, parseAmount } from '../../lib/format';
import { credits, creditsToUnits, unitsToInput } from '../../lib/credits';
import { loadApps, appName, slugify, type AdminApp } from '../../lib/admin-data';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiField from '../../components/ui/UiField.vue';
import UiSelect from '../../components/ui/UiSelect.vue';
import AppPicker from '../../components/ui/AppPicker.vue';

type PlanPrice = { interval: 'month' | 'year'; version: number; currency: string; unit_amount: number; tax_behavior: string; enabled: number; reason: string; created_at: number };
type Plan = { plan_id: string; app_id: string; plan_group?: 'app' | 'ai' | 'storage'; plan_code: string; name: string; description: string; version: number; state: string; grace_days: number;
  entitlement: { ai_tier?: string; features?: string[]; ai_allowance?: { session_units: number; weekly_units: number }; storage_bytes?: number }; position: number; sync_state: string; sync_error: string | null; active_subscribers: number;
  prices: PlanPrice[]; readiness: { ready: boolean; missing: string[] }; updated_at: number };
const plans = ref<Plan[] | null>(null);
const subscriptionApps = ref<Array<{ app_id: string; access_model: string; status: string }>>([]);
const apps = ref<AdminApp[]>([]);
const currency = ref('hkd');
const stripeConfigured = ref(true);
const error = ref('');
const busy = ref(false);
const canWrite = computed(() => hasScope('catalog:write'));
const missingLabels: Record<string, string> = { app_not_subscription_model: 'App doesn’t use the subscription model', app_not_active: 'App isn’t active', no_enabled_price: 'Add a monthly or annual price', name_required: 'Add a name', ai_allowance_required: 'Add the AI allowance', storage_size_required: 'Add the storage size' };
const errorsMap: Record<string, string> = { app_not_subscription_model: 'This App doesn’t use the subscription access model. Change it in AuthCenter first.', plan_version_conflict: 'This plan changed in the meantime. Reopen it.',
  price_version_conflict: 'This price changed in the meantime. Reopen the plan.', plan_configuration_incomplete: 'The plan isn’t ready to sell yet. Complete the missing items first.',
  plan_sync_incomplete: 'Stripe didn’t confirm the product and prices yet. Use “Retry Stripe sync”.', invalid_subscription_plan: 'Check the plan fields: IDs use lowercase letters, digits, - or _.',
  invalid_subscription_price: 'Enter a positive amount.', plan_retired: 'Retired plans can’t be changed.' };
const explain = (code: string) => errorsMap[code] ?? describeError(code);
const groups = computed(() => {
  const map = new Map<string, Plan[]>();
  for (const plan of plans.value ?? []) map.set(plan.app_id, [...(map.get(plan.app_id) ?? []), plan]);
  return [...map.entries()].map(([app, list]) => ({ app, list: list.sort((a, b) => a.position - b.position) }));
});
const latest = (plan: Plan, interval: 'month' | 'year') => plan.prices.find(price => price.interval === interval) ?? null;
const eligibleApp = (app: AdminApp) => !subscriptionApps.value.some(item => item.app_id === app.app_id) ? (app.access_model === 'subscription' ? 'App isn’t active' : 'Uses the ' + app.access_model + ' model, not subscription') : true as const;

// Wizard
const open = ref(false);
const editing = ref<Plan | null>(null);
const step = ref(1);
const errors = useFieldErrors();
const blank = () => ({ plan_group: 'app' as 'app' | 'ai' | 'storage', storageGb: '', app_id: null as string | null, name: '', plan_id: '', plan_code: '', description: '', features: '', grace_days: 3, position: 0,
  allowanceOn: false, session_units: '' as string, weekly_units: '' as string, ai_tier: undefined as string | undefined,
  month: '', year: '', monthOn: true, yearOn: false, tax: 'unspecified', reason: '' });
const form = ref(blank());
const idsTouched = ref(false);
watch(() => [form.value.name, form.value.app_id], () => {
  if (editing.value || idsTouched.value) return;
  const code = slugify(form.value.name, 32) || '';
  form.value.plan_code = code;
  form.value.plan_id = form.value.plan_group !== 'app' ? (code.length >= 3 ? code : code ? 'plan-' + code : '') : form.value.app_id && code ? slugify(form.value.app_id + '-' + code, 64) : '';
});
const steps = computed(() => editing.value ? ['Details', 'Review'] : ['Type', 'Details', 'Prices', 'Review']);
const GB = 1024 ** 3;
const groupLabels = { app: 'App subscription', ai: 'AI plan', storage: 'Storage plan' } as const;
function chooseGroup(group: 'app' | 'ai' | 'storage') {
  form.value.plan_group = group;
  form.value.app_id = group === 'app' ? null : 'billing';
  form.value.allowanceOn = group === 'ai';
}
const stepName = computed(() => steps.value[step.value - 1]);
function create() { editing.value = null; form.value = blank(); idsTouched.value = false; step.value = 1; errors.value = {}; open.value = true; }
function edit(plan: Plan) {
  editing.value = plan; errors.value = {}; step.value = 1;
  form.value = { ...blank(), plan_group: plan.plan_group ?? 'app', storageGb: plan.entitlement.storage_bytes ? String(+(plan.entitlement.storage_bytes / GB).toFixed(3)) : '', app_id: plan.app_id, name: plan.name, plan_id: plan.plan_id, plan_code: plan.plan_code, description: plan.description, features: (plan.entitlement.features ?? []).join('\n'), grace_days: plan.grace_days, position: plan.position,
    allowanceOn: Boolean(plan.entitlement.ai_allowance), session_units: unitsToInput(plan.entitlement.ai_allowance?.session_units), weekly_units: unitsToInput(plan.entitlement.ai_allowance?.weekly_units),
    ai_tier: plan.entitlement.ai_tier };
  open.value = true;
}
function validate() {
  const f = form.value; const e: Record<string, string> = {};
  if (stepName.value === 'Type' && f.plan_group === 'app' && !f.app_id) e.app = 'Choose the subscription App this plan belongs to.';
  if (stepName.value === 'Details') {
    if (!f.name.trim()) e.name = 'Enter the plan name customers will see.';
    if (!/^[a-z0-9][a-z0-9_-]{2,63}$/.test(f.plan_id)) e.plan_id = '3–64 lowercase letters, digits, - or _.';
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(f.plan_code)) e.plan_code = '1–32 lowercase letters, digits, - or _.';
    if (!(Number.isInteger(f.grace_days) && f.grace_days >= 0 && f.grace_days <= 30)) e.grace = 'Enter 0–30 days.';
    if (f.plan_group === 'storage' && !(Number(f.storageGb) > 0 && Number(f.storageGb) <= 102400)) e.storage = 'Enter a size from 0.001 to 102,400 GB.';
    if (f.plan_group === 'ai' && !f.allowanceOn) e.session_units = 'An AI plan needs its 5-hour and weekly allowance.';
    if (f.allowanceOn) {
      if (!creditsToUnits(f.session_units)) e.session_units = 'Enter a US$ amount greater than 0, for example 2.50.';
      if (!creditsToUnits(f.weekly_units)) e.weekly_units = 'Enter a US$ amount greater than 0, for example 20.';
      if (!e.session_units && !e.weekly_units && creditsToUnits(f.session_units)! > creditsToUnits(f.weekly_units)!) e.session_units = 'The 5-hour allowance can’t be larger than the weekly allowance, because every 5-hour window falls inside a week.';
    }
  }
  if (stepName.value === 'Prices') {
    if (!f.monthOn && !f.yearOn) e.prices = 'Offer at least one billing period.';
    if (f.monthOn && !(parseAmount(f.month) ?? 0)) e.month = 'Enter the monthly price, for example 38.';
    if (f.yearOn && !(parseAmount(f.year) ?? 0)) e.year = 'Enter the annual price, for example 380.';
  }
  if (stepName.value === 'Review' && f.reason.trim().length < 3) e.reason = 'Enter an audit reason of at least 3 characters.';
  errors.value = e;
  return !Object.keys(e).length;
}
function next() { if (validate()) step.value++; }
async function save() {
  if (!validate()) return;
  const f = form.value;
  busy.value = true;
  const features = f.features.split('\n').map(item => item.trim()).filter(Boolean);
  // Keep entitlement fields this form does not edit (ai_tier) so saving never drops them.
  const entitlement: Record<string, unknown> = {};
  if (f.ai_tier) entitlement.ai_tier = f.ai_tier;
  if (features.length) entitlement.features = features;
  if (f.allowanceOn) entitlement.ai_allowance = { session_units: creditsToUnits(f.session_units)!, weekly_units: creditsToUnits(f.weekly_units)! };
  if (f.plan_group === 'storage') entitlement.storage_bytes = Math.round(Number(f.storageGb) * GB);
  const plan = await adminSend<{ version: number }>('/v1/admin/subscription-plans', 'POST', { plan_id: f.plan_id, app_id: f.app_id, plan_group: f.plan_group, plan_code: f.plan_code, name: f.name.trim(),
    description: f.description.trim(), grace_days: f.grace_days, entitlement, position: f.position, reason: f.reason.trim(), expected_version: editing.value?.version ?? 0 });
  if (!plan.ok) { busy.value = false; errors.value = { reason: explain(plan.code) }; return; }
  if (!editing.value) {
    for (const [interval, on, text] of [['month', f.monthOn, f.month], ['year', f.yearOn, f.year]] as const) {
      if (!on) continue;
      const price = await adminSend('/v1/admin/subscription-plans/' + f.plan_id + '/prices', 'POST', { interval, currency: currency.value, unit_amount: parseAmount(text), tax_behavior: f.tax, enabled: true, reason: f.reason.trim(), expected_version: 0 });
      if (!price.ok) { busy.value = false; toast(`Plan saved, but the ${interval === 'month' ? 'monthly' : 'annual'} price failed: ${explain(price.code)}`, 'error'); open.value = false; await load(); return; }
    }
  }
  busy.value = false;
  toast(editing.value ? 'Plan updated.' : `Plan “${f.name}” created as a draft. Put it on sale when you’re ready.`);
  open.value = false; await load();
}

// Prices and lifecycle
const priceDrawer = ref<{ plan: Plan; interval: 'month' | 'year' } | null>(null);
const priceForm = ref({ amount: '', tax: 'unspecified', enabled: true, reason: '' });
function openPrice(plan: Plan, interval: 'month' | 'year') {
  const current = latest(plan, interval);
  priceForm.value = { amount: current ? String(current.unit_amount / 100) : '', tax: current?.tax_behavior ?? 'unspecified', enabled: current ? current.enabled === 1 : true, reason: '' };
  errors.value = {}; priceDrawer.value = { plan, interval };
}
async function savePrice() {
  const target = priceDrawer.value; if (!target) return;
  const minor = parseAmount(priceForm.value.amount);
  const e: Record<string, string> = {};
  if (!minor) e.amount = 'Enter a positive amount.';
  if (priceForm.value.reason.trim().length < 3) e.reason = 'Enter an audit reason of at least 3 characters.';
  errors.value = e; if (Object.keys(e).length) return;
  busy.value = true;
  const result = await adminSend('/v1/admin/subscription-plans/' + target.plan.plan_id + '/prices', 'POST', { interval: target.interval, currency: currency.value, unit_amount: minor, tax_behavior: priceForm.value.tax,
    enabled: priceForm.value.enabled, reason: priceForm.value.reason.trim(), expected_version: latest(target.plan, target.interval)?.version ?? 0 });
  busy.value = false;
  if (!result.ok) { errors.value = { reason: explain(result.code) }; return; }
  toast(target.plan.state === 'active' ? 'Price saved. New subscribers see it now; existing subscribers keep their price.' : 'Price saved.');
  priceDrawer.value = null; await load();
}
async function changeState(plan: Plan, state: 'active' | 'disabled' | 'retired') {
  const copy = { active: [`Put ${plan.name} on sale?`, 'Its Stripe product and prices are created or updated, then it appears in the store.', 'Put on sale', undefined],
    disabled: [`Pause sales of ${plan.name}?`, 'It leaves the store. Existing subscriptions continue and renew normally.', 'Pause sales', undefined],
    retired: [`Retire ${plan.name} permanently?`, `New sales stop and its Stripe prices are archived. ${plan.active_subscribers} existing subscription(s) continue until they are cancelled. This can’t be undone.`, 'Retire', 'danger'] }[state];
  const reason = await askReason(copy[1]!, { title: copy[0]!, confirmLabel: copy[2]!, tone: copy[3] as 'danger' | undefined });
  if (!reason) return;
  const result = await adminSend('/v1/admin/subscription-plans/' + plan.plan_id + '/state', 'POST', { state, reason });
  if (result.ok) toast(state === 'active' ? 'Plan is on sale.' : state === 'disabled' ? 'Sales paused.' : 'Plan retired.'); else toast(explain(result.code), 'error');
  await load();
}
async function sync(plan: Plan) {
  const result = await adminSend<{ state: string }>('/v1/admin/subscription-plans/' + plan.plan_id + '/sync', 'POST', { reason: 'Retry Stripe sync' });
  if (result.ok) toast(result.data.state === 'synced' ? 'Stripe is in sync.' : 'Stripe sync: ' + result.data.state, result.data.state === 'synced' ? 'success' : 'info'); else toast(explain(result.code), 'error');
  await load();
}
async function load() {
  const result = await adminGet<{ items: Plan[]; subscription_apps: Array<{ app_id: string; access_model: string; status: string }>; checkout_currency: string; stripe_configured: boolean }>('/v1/admin/subscription-plans');
  if (!result.ok) { error.value = explain(result.code); return; }
  plans.value = result.data.items; subscriptionApps.value = result.data.subscription_apps; currency.value = result.data.checkout_currency; stripeConfigured.value = result.data.stripe_configured;
}
const taxOptions = [{ value: 'unspecified', label: 'Use the Stripe account default' }, { value: 'inclusive', label: 'Tax included in the price' }, { value: 'exclusive', label: 'Tax added at checkout' }];
onMounted(async () => { await load(); apps.value = await loadApps().catch(() => []); });
</script>

<template>
  <PageHeader title="Subscription plans" description="Plans for subscription Apps with monthly or annual prices. A plan goes on sale only when it is complete; price changes never affect existing subscribers.">
    <button v-if="canWrite" type="button" class="btn btn-primary" @click="create"><Plus :size="16" aria-hidden="true" />New plan</button>
  </PageHeader>
  <div v-if="!stripeConfigured" class="callout" data-tone="warning"><Info :size="18" aria-hidden="true" /><div class="callout-body">Stripe isn’t configured for this deployment. Plans can be prepared but not put on sale.</div></div>
  <div v-if="plans !== null && !subscriptionApps.length" class="callout" data-tone="neutral"><Info :size="18" aria-hidden="true" /><div class="callout-body"><strong>No App uses the subscription model yet (AI and storage plans are available)</strong>
    <span>Register or convert an App in AuthCenter with the “Subscription” access model. It appears here after synchronization, and then you can create plans for it.</span></div></div>
  <p v-if="error" class="callout" data-tone="danger" role="alert">{{ error }}</p>
  <div v-else-if="plans === null" class="stack-sm"><span v-for="n in 3" :key="n" class="skeleton" style="height:48px" /></div>
  <EmptyState v-else-if="!plans.length" :icon="CircleDollarSign" title="No subscription plans yet" :description="'Create an AI plan, a storage plan or an App subscription, add prices, then put it on sale.'">
    <button v-if="canWrite" type="button" class="btn btn-primary" @click="create">Create a plan</button>
  </EmptyState>
  <section v-for="group in groups" v-else :key="group.app" class="panel">
    <div class="panel-head"><h2>{{ group.app === 'billing' ? 'Platform plans' : appName(apps, group.app) }}</h2><span class="subtle-text">{{ group.app === 'billing' ? 'AI plans and storage plans, used in every App' : group.app }}</span></div>
    <div class="table-wrap flush"><table class="table">
      <thead><tr><th>Plan</th><th class="num">Monthly</th><th class="num">Annual</th><th class="num">Subscribers</th><th>Status</th><th class="actions">Actions</th></tr></thead>
      <tbody><tr v-for="plan in group.list" :key="plan.plan_id">
        <td><div class="cell-main"><span>{{ plan.name }} <span v-if="plan.plan_group && plan.plan_group !== 'app'" class="badge" :data-tone="plan.plan_group === 'ai' ? 'accent' : 'info'">{{ groupLabels[plan.plan_group] }}</span></span><span class="mono">{{ plan.plan_id }} · v{{ plan.version }} · {{ plan.grace_days }}-day grace</span></div>
          <div v-if="!plan.readiness.ready && plan.state !== 'retired'" class="row" style="gap:4px;margin-top:4px"><span v-for="code in plan.readiness.missing" :key="code" class="badge" data-tone="warning">{{ missingLabels[code] ?? code }}</span></div></td>
        <td v-for="interval in ['month', 'year'] as const" :key="interval" class="num">
          <template v-if="latest(plan, interval)">{{ moneyExact(latest(plan, interval)!.unit_amount, latest(plan, interval)!.currency) }}<div v-if="!latest(plan, interval)!.enabled" class="subtle-text">Not offered</div></template><span v-else class="subtle-text">—</span>
          <div v-if="isOwner && plan.state !== 'retired'"><button type="button" class="link-button" style="font-size:var(--text-sm)" :aria-label="`${latest(plan, interval) ? 'Edit' : 'Add'} the ${interval === 'month' ? 'monthly' : 'annual'} price of ${plan.name}`" @click="openPrice(plan, interval)">{{ latest(plan, interval) ? 'Edit' : 'Add' }}</button></div></td>
        <td class="num">{{ plan.active_subscribers }}</td>
        <td><StatusBadge :status="plan.state" :label="plan.state === 'active' ? 'On sale' : undefined" /><div v-if="plan.state === 'active' && plan.sync_state !== 'synced'" class="subtle-text">Stripe: {{ plan.sync_state.replace(/_/g, ' ') }}</div></td>
        <td class="actions"><span v-if="canWrite && plan.state !== 'retired'" class="row" style="justify-content:flex-end;flex-wrap:nowrap">
          <button v-if="plan.state !== 'active'" type="button" class="btn btn-primary btn-sm" :disabled="!plan.readiness.ready" :title="plan.readiness.ready ? undefined : 'Complete the missing items first'" @click="changeState(plan, 'active')">Put on sale</button>
          <button v-if="plan.state === 'active' && plan.sync_state !== 'synced'" type="button" class="btn btn-secondary btn-sm" @click="sync(plan)">Retry Stripe sync</button>
          <button v-if="plan.state === 'active'" type="button" class="btn btn-ghost btn-sm" @click="changeState(plan, 'disabled')">Pause</button>
          <button type="button" class="btn btn-ghost btn-sm" @click="edit(plan)">Edit</button>
          <button type="button" class="btn btn-danger-ghost btn-sm" @click="changeState(plan, 'retired')">Retire</button></span></td>
      </tr></tbody></table></div>
  </section>

  <UiDrawer :open="open" size="lg" :title="editing ? 'Edit ' + editing.name : 'New subscription plan'" :description="editing ? 'Prices are edited from the plan list.' : 'The plan is created as a draft; it isn’t sold until you put it on sale.'" :busy="busy" :dirty="open && !!form.name" @close="open = false">
    <template #steps><ol class="drawer-steps" style="list-style:none;margin:0"><li v-for="(label, index) in steps" :key="label" class="step" :aria-current="step === index + 1 ? 'step' : undefined" :data-done="step > index + 1"><span class="step-num">{{ index + 1 }}</span>{{ label }}</li></ol></template>
    <template v-if="stepName === 'Type'">
      <fieldset class="choice-grid" style="border:0;padding:0;margin:0 0 var(--space-4)">
        <legend class="field-label" style="margin-bottom:var(--space-2)">What kind of plan? <a href="/user/docs/en/admin.html#ai-plan" style="font-weight:400">Learn more</a></legend>
        <label class="choice-card" :data-selected="form.plan_group === 'ai'"><input type="radio" name="plan-group" :checked="form.plan_group === 'ai'" @change="chooseGroup('ai')"><span><strong>AI plan</strong><small>A platform AI tier such as Pro or Max: 5-hour and weekly allowance in US$, used in every App. One AI plan per person.</small></span></label>
        <label class="choice-card" :data-selected="form.plan_group === 'storage'"><input type="radio" name="plan-group" :checked="form.plan_group === 'storage'" @change="chooseGroup('storage')"><span><strong>Storage plan</strong><small>Extra storage shared by every App, for as long as it is paid. Can be combined with an AI plan.</small></span></label>
        <label class="choice-card" :data-selected="form.plan_group === 'app'"><input type="radio" name="plan-group" :checked="form.plan_group === 'app'" @change="chooseGroup('app')"><span><strong>App subscription</strong><small>Access to one subscription-model App. AI allowances come from AI plans.</small></span></label>
      </fieldset>
      <UiField v-if="form.plan_group === 'app'" label="Subscription App" hint="Only active Apps that use the subscription access model can have plans. Others are shown with the reason." required :error="errors.app" v-slot="{ id, describedby, invalid }">
        <AppPicker v-model="form.app_id" :apps="apps" :eligible="eligibleApp" :input-id="id" :describedby="describedby" :invalid="invalid" />
      </UiField>
    </template>
    <template v-else-if="stepName === 'Details'">
      <UiField label="Plan name" hint="Shown in the store, for example “Scribe Plus”." required :error="errors.name" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.name" class="input" maxlength="80" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      <div class="form-grid">
        <UiField label="Plan ID" :hint="editing ? 'Can’t change after creation.' : 'Generated from the App and name. Permanent once created.'" required :error="errors.plan_id" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.plan_id" class="input mono" :readonly="!!editing" :aria-describedby="describedby" :aria-invalid="invalid" @input="idsTouched = true"></UiField>
        <UiField label="Plan code" :hint="editing ? 'Can’t change after creation.' : 'Short code unique within the App, used by integrations.'" required :error="errors.plan_code" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.plan_code" class="input mono" :readonly="!!editing" :aria-describedby="describedby" :aria-invalid="invalid" @input="idsTouched = true"></UiField>
      </div>
      <UiField label="Description" hint="One or two sentences for the store." optional v-slot="{ id }"><textarea :id="id" v-model="form.description" class="textarea" rows="2" maxlength="500" /></UiField>
      <UiField label="Features" hint="One per line, for example “Unlimited documents”." optional v-slot="{ id }"><textarea :id="id" v-model="form.features" class="textarea" rows="3" /></UiField>
      <div class="form-grid">
        <UiField label="Grace period (days)" hint="Access continues this long after a paid period ends, for example when a renewal payment fails. 0–30." required :error="errors.grace" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.number="form.grace_days" class="input" type="number" min="0" max="30" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
        <UiField label="Display order" hint="Lower numbers appear first in the store." optional v-slot="{ id }"><input :id="id" v-model.number="form.position" class="input" type="number"></UiField>
      </div>
      <UiField v-if="form.plan_group === 'storage'" label="Storage (GB)" hint="Capacity shared by every App while the plan is paid, including the grace period." required :error="errors.storage" v-slot="{ id, describedby, invalid }">
        <input :id="id" v-model="form.storageGb" class="input" inputmode="decimal" placeholder="For example 100" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      <fieldset v-if="form.plan_group === 'ai' || (form.plan_group === 'app' && form.allowanceOn)" class="allowance-fieldset">
        <legend>AI allowance</legend>
        <label v-if="form.plan_group === 'app'" class="switch-row" style="padding:0">
          <span class="switch-row-copy"><strong>Include a 5-hour and weekly AI allowance</strong><span>Subscribers get these limits while the subscription is paid, including the grace period. Usage beyond them can use Extra AI Credits if the person turned that on. <a href="/user/docs/en/admin.html#ai-allowance">How allowances work</a></span></span>
          <input v-model="form.allowanceOn" type="checkbox" role="switch" class="switch">
        </label>
        <div v-if="form.allowanceOn" class="form-grid">
          <UiField label="5-hour allowance (US$)" hint="AI usage per 5-hour window, at provider cost in US dollars, for example 2.50. Customers see only a percentage." required :error="errors.session_units" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.session_units" class="input" inputmode="decimal" placeholder="US$" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
          <UiField label="Weekly allowance (US$)" hint="AI usage per 7-day window in US dollars, for example 20. At least the 5-hour allowance." required :error="errors.weekly_units" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.weekly_units" class="input" inputmode="decimal" placeholder="US$" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
        </div>
        <p v-if="editing && editing.active_subscribers" class="subtle-text">A changed allowance reaches the {{ editing.active_subscribers }} current subscribers within a few minutes. Their windows keep their current reset times.</p>
        <p class="subtle-text">Someone with two subscriptions that each include an allowance is flagged under Reconciliation; allowances are never added together.</p>
      </fieldset>
    </template>
    <template v-else-if="stepName === 'Prices'">
      <p v-if="errors.prices" class="field-error" role="alert">{{ errors.prices }}</p>
      <label class="check"><input v-model="form.monthOn" type="checkbox"><span class="check-copy"><strong>Monthly</strong><small>Billed every month</small></span></label>
      <UiField v-if="form.monthOn" :label="'Monthly price (' + currency.toUpperCase() + ')'" required :error="errors.month" v-slot="{ id, describedby, invalid }"><div class="input-affix" style="max-width:14rem"><span class="affix">{{ currency.toUpperCase() }}</span><input :id="id" v-model="form.month" class="input" inputmode="decimal" :aria-describedby="describedby" :aria-invalid="invalid"></div></UiField>
      <label class="check"><input v-model="form.yearOn" type="checkbox"><span class="check-copy"><strong>Annual</strong><small>Billed once a year</small></span></label>
      <UiField v-if="form.yearOn" :label="'Annual price (' + currency.toUpperCase() + ')'" required :error="errors.year" v-slot="{ id, describedby, invalid }"><div class="input-affix" style="max-width:14rem"><span class="affix">{{ currency.toUpperCase() }}</span><input :id="id" v-model="form.year" class="input" inputmode="decimal" :aria-describedby="describedby" :aria-invalid="invalid"></div></UiField>
      <UiField label="Tax" required v-slot="{ id }"><UiSelect :id="id" v-model="form.tax" :options="taxOptions" label="Tax" /></UiField>
    </template>
    <template v-else>
      <div class="subtle-box">
        <div class="kv-row"><span>Type</span><span>{{ groupLabels[form.plan_group] }}</span></div>
        <div v-if="form.plan_group === 'app'" class="kv-row"><span>App</span><span>{{ appName(apps, form.app_id) }}</span></div>
        <div v-if="form.plan_group === 'storage'" class="kv-row"><span>Storage</span><span>{{ form.storageGb }} GB</span></div>
        <div class="kv-row"><span>Name</span><strong>{{ form.name }}</strong></div>
        <div class="kv-row"><span>Plan ID / code</span><span class="mono">{{ form.plan_id }} / {{ form.plan_code }}</span></div>
        <div class="kv-row"><span>Grace period</span><span>{{ form.grace_days }} days</span></div>
        <div class="kv-row"><span>AI allowance</span><span>{{ form.allowanceOn ? `US$${credits(creditsToUnits(form.session_units), 6)} per 5 hours · US$${credits(creditsToUnits(form.weekly_units), 6)} per week` : 'Not included' }}</span></div>
        <template v-if="!editing"><div v-if="form.monthOn" class="kv-row"><span>Monthly</span><span>{{ moneyExact(parseAmount(form.month) ?? 0, currency) }}</span></div>
          <div v-if="form.yearOn" class="kv-row"><span>Annual</span><span>{{ moneyExact(parseAmount(form.year) ?? 0, currency) }}</span></div></template>
      </div>
      <p class="subtle-text">Customers can hold one active subscription per App. Cancellation takes effect at the end of the paid period.</p>
      <UiField label="Audit reason" hint="Example: “New Plus tier approved for launch”." required :error="errors.reason" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.reason" data-suggest="New subscription plan approved" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
    </template>
    <template #footer>
      <span class="foot-note">Step {{ step }} of {{ steps.length }}</span>
      <button v-if="step > 1" type="button" class="btn btn-secondary" :disabled="busy" @click="step--">Back</button>
      <button v-if="step < steps.length" type="button" class="btn btn-primary" @click="next">Continue</button>
      <button v-else type="button" class="btn btn-primary" :disabled="busy" @click="save"><span v-if="busy" class="spinner" aria-hidden="true" />{{ editing ? 'Save changes' : 'Create draft plan' }}</button>
    </template>
  </UiDrawer>

  <UiDrawer :open="!!priceDrawer" :title="priceDrawer ? (priceDrawer.interval === 'month' ? 'Monthly' : 'Annual') + ' price · ' + priceDrawer.plan.name : ''" :description="priceDrawer?.plan.state === 'active' ? 'This plan is on sale: new subscribers see the change immediately. Existing subscribers keep their current price.' : 'The plan isn’t on sale yet.'" :busy="busy" @close="priceDrawer = null">
    <template v-if="priceDrawer">
      <UiField :label="'Price (' + currency.toUpperCase() + ')'" required :error="errors.amount" v-slot="{ id, describedby, invalid }"><div class="input-affix" style="max-width:14rem"><span class="affix">{{ currency.toUpperCase() }}</span><input :id="id" v-model="priceForm.amount" class="input" inputmode="decimal" :aria-describedby="describedby" :aria-invalid="invalid"></div></UiField>
      <UiField label="Tax" required v-slot="{ id }"><UiSelect :id="id" v-model="priceForm.tax" :options="taxOptions" label="Tax" /></UiField>
      <label class="switch-row"><span class="switch-row-copy"><strong>Offer this billing period</strong><span>Turn off to stop offering it without deleting its history.</span></span><input v-model="priceForm.enabled" type="checkbox" role="switch" class="switch"></label>
      <UiField label="Audit reason" required :error="errors.reason" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="priceForm.reason" data-suggest="Approved plan price update" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      <div v-if="priceDrawer.plan.prices.length" class="stack-sm"><h3 style="font-size:var(--text-md)">Current prices</h3>
        <div v-for="price in priceDrawer.plan.prices" :key="price.interval" class="kv-row"><span>{{ price.interval === 'year' ? 'Annual' : 'Monthly' }} v{{ price.version }}</span><span>{{ moneyExact(price.unit_amount, price.currency) }} · {{ dateTime(price.created_at) }}</span></div></div>
    </template>
    <template #footer><button type="button" class="btn btn-secondary" :disabled="busy" @click="priceDrawer = null">Cancel</button><button type="button" class="btn btn-primary" :disabled="busy" @click="savePrice"><span v-if="busy" class="spinner" aria-hidden="true" />Save price</button></template>
  </UiDrawer>
</template>
