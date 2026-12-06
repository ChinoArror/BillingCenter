<script setup lang="ts">
import { askConfirm, askReason } from '../lib/confirm';
import { computed, onMounted, ref } from 'vue';
import { adminGet, adminSend, describeError, formatAmount, formatEpoch } from '../lib/admin-api';

type PlanPrice = { interval: 'month' | 'year'; version: number; currency: string; unit_amount: number; tax_behavior: string; enabled: number; reason: string; created_at: number };
type LivePrice = { billing_interval: string; version: number; unit_amount: number; currency: string };
type Plan = { plan_id: string; app_id: string; plan_code: string; name: string; description: string; version: number; state: string;
  grace_days: number; entitlement: { ai_tier?: string; features?: string[] }; position: number; sync_state: string; sync_error: string | null;
  active_subscribers: number; prices: PlanPrice[]; live_prices: LivePrice[]; readiness: { ready: boolean; missing: string[] }; updated_at: number };
type App = { app_id: string; access_model: string; status: string };

const props = defineProps<{ canWrite: boolean; isOwner: boolean }>();
const plans = ref<Plan[] | null>(null);
const apps = ref<App[]>([]);
const currency = ref('hkd');
const stripeConfigured = ref(false);
const error = ref('');
const message = ref('');
const busy = ref(false);
const blank = () => ({ plan_id: '', app_id: '', plan_code: '', name: '', description: '', grace_days: 3, ai_tier: '', features: '', position: 0, reason: '', expected_version: 0 });
const form = ref(blank());
const priceForm = ref({ plan_id: '', interval: 'month' as 'month' | 'year', amount: null as number | null, tax: 'unspecified', enabled: true, reason: '' });
const stateLabels: Record<string, string> = { draft: 'Draft', active: 'On sale', disabled: 'Paused', retired: 'Retired' };
const missingLabels: Record<string, string> = { app_not_subscription_model: 'The App is not on the subscription access model',
  app_not_active: 'The App is not active', no_enabled_price: 'Add at least one enabled monthly or annual price', name_required: 'Add a plan name' };
const intervalLabel = (value: string) => value === 'year' ? 'Annual' : 'Monthly';
const latestFor = (plan: Plan, interval: string) => plan.prices.find(price => price.interval === interval) ?? null;
const editingPlan = computed(() => plans.value?.find(plan => plan.plan_id === priceForm.value.plan_id) ?? null);
const errors: Record<string, string> = {
  app_not_subscription_model: 'This App does not use the subscription access model. Change its access model in AuthCenter first.',
  plan_version_conflict: 'This plan changed in the meantime. Reload and review it again.',
  price_version_conflict: 'This price changed in the meantime. Reload and review it again.',
  plan_configuration_incomplete: 'The offering is not ready: complete its configuration first.',
  plan_sync_incomplete: 'Stripe did not confirm the product and prices. Retry the sync.',
  invalid_subscription_plan: 'Check the plan fields: ID and code use lowercase letters, digits, hyphens or underscores.',
  invalid_subscription_price: 'Enter a positive amount and choose monthly or annual.',
  plan_retired: 'Retired offerings cannot be changed.',
};
const explain = (code: string) => errors[code] ?? describeError(code);

async function load() {
  const result = await adminGet<{ items: Plan[]; subscription_apps: App[]; checkout_currency: string; stripe_configured: boolean }>('/v1/admin/subscription-plans');
  if (!result.ok) { error.value = explain(result.code); return; }
  plans.value = result.data.items; apps.value = result.data.subscription_apps;
  currency.value = result.data.checkout_currency; stripeConfigured.value = result.data.stripe_configured;
}

function edit(plan: Plan) {
  form.value = { plan_id: plan.plan_id, app_id: plan.app_id, plan_code: plan.plan_code, name: plan.name, description: plan.description,
    grace_days: plan.grace_days, ai_tier: plan.entitlement.ai_tier ?? '', features: (plan.entitlement.features ?? []).join('\n'),
    position: plan.position, reason: '', expected_version: plan.version };
}

async function savePlan() {
  const f = form.value;
  const entitlement: Record<string, unknown> = {};
  if (f.ai_tier.trim()) entitlement.ai_tier = f.ai_tier.trim();
  const features = f.features.split('\n').map(item => item.trim()).filter(Boolean);
  if (features.length) entitlement.features = features;
  busy.value = true;
  const result = await adminSend<{ version: number }>('/v1/admin/subscription-plans', 'POST', { plan_id: f.plan_id, app_id: f.app_id, plan_code: f.plan_code,
    name: f.name, description: f.description, grace_days: f.grace_days, entitlement, position: f.position, reason: f.reason, expected_version: f.expected_version });
  busy.value = false;
  message.value = result.ok ? `Plan saved (version ${result.data.version}).` : explain(result.code);
  if (result.ok) form.value = blank();
  await load();
}

function openPrice(plan: Plan, interval: 'month' | 'year') {
  const latest = latestFor(plan, interval);
  priceForm.value = { plan_id: plan.plan_id, interval, amount: latest ? latest.unit_amount / 100 : null, tax: latest?.tax_behavior ?? 'unspecified', enabled: latest ? latest.enabled === 1 : true, reason: '' };
}

async function savePrice() {
  const plan = editingPlan.value;
  if (!plan) return;
  const p = priceForm.value;
  const minor = Math.round((p.amount ?? 0) * 100);
  if (minor <= 0) { message.value = explain('invalid_subscription_price'); return; }
  const live = plan.state === 'active';
  if (!await askConfirm(live ? 'The offering is on sale, so new subscribers see this price immediately. Existing subscribers keep their current price.' : 'The plan is not on sale yet; the price applies when it goes on sale.',
    { title: `${p.enabled ? 'Set' : 'Disable'} the ${intervalLabel(p.interval).toLowerCase()} price of ${plan.name} at ${formatAmount(minor, currency.value)}?`, confirmLabel: p.enabled ? 'Save price' : 'Disable price' })) return;
  busy.value = true;
  const result = await adminSend('/v1/admin/subscription-plans/' + plan.plan_id + '/prices', 'POST', { interval: p.interval, currency: currency.value,
    unit_amount: minor, tax_behavior: p.tax, enabled: p.enabled, reason: p.reason, expected_version: latestFor(plan, p.interval)?.version ?? 0 });
  busy.value = false;
  message.value = result.ok ? 'Price saved.' : explain(result.code);
  if (result.ok) priceForm.value.plan_id = '';
  await load();
}

async function changeState(plan: Plan, state: 'active' | 'disabled' | 'retired') {
  const prompts = { active: `Put ${plan.name} on sale? Its Stripe product and prices are created or updated first.`,
    disabled: `Pause sales of ${plan.name}? Existing subscriptions continue.`,
    retired: `Retire ${plan.name} permanently? New sales stop and its Stripe prices are archived. Existing subscriptions continue until they are cancelled.` };
  const reason = await askReason(prompts[state], { title: state === 'active' ? 'Put on sale?' : state === 'disabled' ? 'Pause sales?' : 'Retire permanently?',
    confirmLabel: state === 'active' ? 'Put on sale' : state === 'disabled' ? 'Pause sales' : 'Retire', tone: state === 'retired' ? 'danger' : undefined });
  if (!reason) return;
  const result = await adminSend<{ missing?: string[] }>('/v1/admin/subscription-plans/' + plan.plan_id + '/state', 'POST', { state, reason });
  message.value = result.ok ? 'Offering updated.' : explain(result.code);
  await load();
}

async function sync(plan: Plan) {
  const result = await adminSend<{ state: string }>('/v1/admin/subscription-plans/' + plan.plan_id + '/sync', 'POST', { reason: 'Retry Stripe sync' });
  message.value = result.ok ? `Stripe sync: ${result.data.state}.` : explain(result.code);
  await load();
}
onMounted(load);
</script>

<template>
  <section class="section-stack">
    <article class="ui-card section-stack" aria-labelledby="subs-heading">
      <h2 id="subs-heading">Subscription offerings</h2>
      <p class="muted">Each subscription App has its own plans, monthly and annual prices and entitlement rules. An offering goes on sale only when its configuration is complete; price changes never affect existing subscribers.</p>
      <p v-if="!stripeConfigured" class="muted" role="note">Stripe is not configured for this deployment. Plans can be prepared but not put on sale.</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!plans" role="status">Loading offerings…</p>
      <div v-else-if="plans.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>Plan</th><th>App</th><th>Monthly</th><th>Annual</th><th>Subscribers</th><th>Status</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody><tr v-for="plan in plans" :key="plan.plan_id">
            <td>{{ plan.name }} <small class="muted">({{ plan.plan_id }}, v{{ plan.version }})</small>
              <small v-if="!plan.readiness.ready && plan.state !== 'retired'" class="muted"><br>{{ plan.readiness.missing.map(code => missingLabels[code] ?? code).join(' · ') }}</small></td>
            <td>{{ plan.app_id }}</td>
            <td v-for="interval in ['month', 'year'] as const" :key="interval">
              <template v-if="latestFor(plan, interval)">{{ formatAmount(latestFor(plan, interval)!.unit_amount, latestFor(plan, interval)!.currency) }}
                <small class="muted">{{ latestFor(plan, interval)!.enabled ? '' : '(off)' }}</small></template><template v-else>—</template>
              <button v-if="props.isOwner && plan.state !== 'retired'" class="ui-button-ghost" type="button" :aria-label="`Edit ${intervalLabel(interval)} price of ${plan.name}`" @click="openPrice(plan, interval)">Edit</button>
            </td>
            <td>{{ plan.active_subscribers }}</td>
            <td><span class="status-pill" :class="plan.state === 'active' ? 'status-pill--success' : plan.state === 'retired' ? 'status-pill--danger' : 'status-pill--primary'">{{ stateLabels[plan.state] ?? plan.state }}</span>
              <small v-if="plan.state === 'active' && plan.sync_state !== 'synced'" class="muted"> · Stripe {{ plan.sync_state }}</small></td>
            <td class="row-actions">
              <template v-if="props.canWrite && plan.state !== 'retired'">
                <button class="ui-button-ghost" type="button" @click="edit(plan)">Edit</button>
                <button v-if="plan.state !== 'active'" class="ui-button-secondary" type="button" :disabled="!plan.readiness.ready" @click="changeState(plan, 'active')">Put on sale</button>
                <button v-if="plan.state === 'active'" class="ui-button-ghost" type="button" @click="changeState(plan, 'disabled')">Pause</button>
                <button v-if="plan.state === 'active' && plan.sync_state !== 'synced'" class="ui-button-ghost" type="button" @click="sync(plan)">Retry sync</button>
                <button class="ui-button-ghost" type="button" @click="changeState(plan, 'retired')">Retire</button>
              </template>
            </td>
          </tr></tbody></table>
      </div>
      <p v-else class="muted">No subscription offerings yet.</p>
      <p v-if="message" role="status">{{ message }}</p>
    </article>

    <form v-if="props.isOwner && editingPlan" class="ui-card section-stack" aria-labelledby="price-form" @submit.prevent="savePrice">
      <h2 id="price-form">{{ intervalLabel(priceForm.interval) }} price · {{ editingPlan.name }}</h2>
      <div class="admin-grid">
        <label>Amount ({{ currency.toUpperCase() }}) <input v-model.number="priceForm.amount" class="ui-input" type="number" min="0.01" step="0.01" required></label>
        <label>Tax behavior <select v-model="priceForm.tax" class="ui-input"><option value="unspecified">Use Stripe account default</option><option value="inclusive">Inclusive</option><option value="exclusive">Exclusive</option></select></label>
        <label class="check-row"><input v-model="priceForm.enabled" type="checkbox" role="switch"> Offer this interval</label>
      </div>
      <label>Audit reason <input v-model="priceForm.reason" class="ui-input" required minlength="3" maxlength="300"></label>
      <div class="inline-form">
        <button class="ui-button-primary" type="submit" :disabled="busy">Save price</button>
        <button class="ui-button-ghost" type="button" @click="priceForm.plan_id = ''">Cancel</button>
      </div>
      <details v-if="editingPlan.prices.length"><summary>Current prices</summary>
        <ul class="plain-list"><li v-for="price in editingPlan.prices" :key="price.interval">{{ intervalLabel(price.interval) }} v{{ price.version }} · {{ formatAmount(price.unit_amount, price.currency) }} · {{ price.reason }} · {{ formatEpoch(price.created_at) }}</li></ul>
      </details>
    </form>

    <form v-if="props.canWrite" class="ui-card section-stack" aria-labelledby="plan-form" @submit.prevent="savePlan">
      <h2 id="plan-form">{{ form.expected_version ? 'Edit plan' : 'New plan' }}</h2>
      <p v-if="!apps.length" class="muted">No App uses the subscription access model yet. Register or convert an App in AuthCenter first.</p>
      <div class="admin-grid">
        <label>App <select v-model="form.app_id" class="ui-input" required :disabled="Boolean(form.expected_version)">
          <option value="" disabled>Select an App</option><option v-for="app in apps" :key="app.app_id" :value="app.app_id">{{ app.app_id }}</option></select></label>
        <label>Plan ID <input v-model="form.plan_id" class="ui-input" required pattern="[a-z0-9][a-z0-9_\-]{2,63}" :readonly="Boolean(form.expected_version)"></label>
        <label>Plan code <input v-model="form.plan_code" class="ui-input" required pattern="[a-z0-9][a-z0-9_\-]{0,31}" :readonly="Boolean(form.expected_version)"></label>
        <label>Name <input v-model="form.name" class="ui-input" required maxlength="80"></label>
        <label>Grace period (days) <input v-model.number="form.grace_days" class="ui-input" type="number" min="0" max="30" required></label>
        <label>Display order <input v-model.number="form.position" class="ui-input" type="number"></label>
        <label>AI tier label (optional) <input v-model="form.ai_tier" class="ui-input" pattern="[a-z0-9_\-]{1,32}"></label>
      </div>
      <label>Description <textarea v-model="form.description" class="ui-input" maxlength="500" rows="2"></textarea></label>
      <label>Features (one per line) <textarea v-model="form.features" class="ui-input" rows="3"></textarea></label>
      <p class="muted">Access is granted for each paid period plus the grace period. Cancellation takes effect at the end of the paid period; one active subscription per App and user.</p>
      <label>Audit reason <input v-model="form.reason" class="ui-input" required minlength="3" maxlength="300"></label>
      <div class="inline-form">
        <button class="ui-button-primary" type="submit" :disabled="busy">Save plan</button>
        <button v-if="form.expected_version" class="ui-button-ghost" type="button" @click="form = blank()">Cancel</button>
      </div>
    </form>
  </section>
</template>
