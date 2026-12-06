<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { adminGet, adminSend, describeError, formatEpoch } from '../lib/admin-api';

type Model = { model_code: string; label: string; project_code: string; provider_model: string; max_input_bytes: number; max_output_tokens: number;
  reserve_units: number; enabled: boolean; usage_weight: number; app_ids: string[] | null; plan_ids: string[] | null;
  input_cost_per_mtok: number | null; output_cost_per_mtok: number | null; version: number; upstream_listed: boolean | null; updated_at: number | null };
type Limit = { project_code: string; provider_model: string; rate_rpm: number; rate_tpm: number; rate_rpd: number; concurrency: number;
  daily_token_cap: number | null; daily_cost_cap: number | null; aliases: number };
type Upstream = { name: string; display_name: string; input_token_limit: number | null; output_token_limit: number | null };
type Usage = { model_code: string; requests: number; succeeded: number; failed: number; unknown: number; input_tokens: number | null;
  output_tokens: number | null; thinking_tokens: number | null; total_tokens: number | null; billed_units: number | null };
type Fact = { app_id: string; operation_id: string; model_code: string; recorded_at: number; result: string; total_tokens: number | null; billed_units: number | null };
type Overview = { gateway_enabled: boolean; provider_configured: boolean; project_code: string | null; items: Model[]; provider_limits: Limit[];
  last_check: { checked_at: number; status: string; detail: string | null; models: Upstream[] } | null; usage_7d: Usage[];
  plans: { plan_id: string; app_id: string; name: string; state: string }[]; apps: string[] };

const props = defineProps<{ isOwner: boolean }>();
const data = ref<Overview | null>(null);
const facts = ref<Fact[]>([]);
const error = ref('');
const message = ref('');
const busy = ref(false);
const blankAlias = () => ({ model_code: '', label: '', provider_model: '', max_input_bytes: 16384, max_output_tokens: 2048, reserve_units: 20000,
  usage_weight: 100, enabled: false, restrict_apps: false, app_ids: [] as string[], restrict_plans: false, plan_ids: [] as string[],
  input_cost: null as number | null, output_cost: null as number | null, reason: '', expected_version: 0 });
const alias = ref(blankAlias());
const blankLimit = () => ({ provider_model: '', rate_rpm: null as number | null, rate_tpm: null as number | null, rate_rpd: null as number | null,
  concurrency: null as number | null, daily_token_cap: null as number | null, daily_cost_cap: null as number | null, reason: '' });
const limit = ref(blankLimit());
const upstream = computed(() => data.value?.last_check?.models ?? []);
const pools = computed(() => new Set((data.value?.provider_limits ?? []).map(item => item.provider_model)));
const fmt = (value: number | null | undefined) => value == null ? '—' : value.toLocaleString('en');
const resultLabels: Record<string, string> = { succeeded: 'Succeeded', failed: 'Failed (not billed)', unknown: 'Pending reconciliation' };
const errors: Record<string, string> = {
  provider_limits_required: 'Set the provider limits for this upstream model first. Aliases of the same model share them.',
  model_version_conflict: 'This alias changed in the meantime. Reload and review it again.',
  invalid_model: 'Check the alias fields. Aliases use lowercase letters, digits, dots, hyphens or underscores; upstream models start with “gemini-”.',
  invalid_provider_limits: 'Enter positive whole numbers for every limit.',
  provider_not_configured: 'The Gemini provider is not configured for this deployment.',
  check_rate_limited: 'A check ran moments ago. Try again in 30 seconds.',
};
const explain = (code: string) => errors[code] ?? describeError(code);

async function load() {
  const [overview, usage] = await Promise.all([adminGet<Overview>('/v1/admin/ai/models'), adminGet<{ items: Fact[] }>('/v1/admin/ai/usage')]);
  if (overview.ok) data.value = overview.data; else error.value = explain(overview.code);
  if (usage.ok) facts.value = usage.data.items.slice(0, 25);
}

async function check() {
  busy.value = true;
  const result = await adminSend<{ status: string; models: Upstream[]; detail: string | null }>('/v1/admin/ai/check', 'POST', {});
  busy.value = false;
  message.value = result.ok ? (result.data.status === 'pass' ? `Provider reachable: ${result.data.models.length} text models available.` : `Provider check failed (${result.data.detail ?? 'unknown'}).`) : explain(result.code);
  await load();
}

function editAlias(model: Model) {
  alias.value = { model_code: model.model_code, label: model.label, provider_model: model.provider_model, max_input_bytes: model.max_input_bytes,
    max_output_tokens: model.max_output_tokens, reserve_units: model.reserve_units, usage_weight: model.usage_weight, enabled: model.enabled,
    restrict_apps: model.app_ids !== null, app_ids: [...(model.app_ids ?? [])], restrict_plans: model.plan_ids !== null, plan_ids: [...(model.plan_ids ?? [])],
    input_cost: model.input_cost_per_mtok, output_cost: model.output_cost_per_mtok, reason: '', expected_version: model.version };
}

async function saveAlias() {
  const a = alias.value;
  busy.value = true;
  const result = await adminSend<{ version: number }>('/v1/admin/ai/models', 'POST', { model_code: a.model_code, label: a.label, provider_model: a.provider_model.trim(),
    max_input_bytes: a.max_input_bytes, max_output_tokens: a.max_output_tokens, reserve_units: a.reserve_units, usage_weight: a.usage_weight, enabled: a.enabled,
    app_ids: a.restrict_apps ? a.app_ids : null, plan_ids: a.restrict_plans ? a.plan_ids : null,
    input_cost_per_mtok: a.input_cost ?? null, output_cost_per_mtok: a.output_cost ?? null, reason: a.reason, expected_version: a.expected_version });
  busy.value = false;
  message.value = result.ok ? `Alias saved (version ${result.data.version}). The change applies to new requests immediately.` : explain(result.code);
  if (result.ok) alias.value = blankAlias();
  await load();
}

function editLimit(item: Limit | null, model = '') {
  limit.value = item ? { provider_model: item.provider_model, rate_rpm: item.rate_rpm, rate_tpm: item.rate_tpm, rate_rpd: item.rate_rpd,
    concurrency: item.concurrency, daily_token_cap: item.daily_token_cap, daily_cost_cap: item.daily_cost_cap, reason: '' } : { ...blankLimit(), provider_model: model };
}

async function saveLimit() {
  const l = limit.value;
  busy.value = true;
  const result = await adminSend('/v1/admin/ai/limits', 'POST', { provider_model: l.provider_model.trim(), rate_rpm: l.rate_rpm, rate_tpm: l.rate_tpm, rate_rpd: l.rate_rpd,
    concurrency: l.concurrency, daily_token_cap: l.daily_token_cap || null, daily_cost_cap: l.daily_cost_cap || null, reason: l.reason });
  busy.value = false;
  message.value = result.ok ? 'Provider limits saved.' : explain(result.code);
  if (result.ok) limit.value = blankLimit();
  await load();
}
onMounted(load);
</script>

<template>
  <section class="section-stack">
    <article class="ui-card section-stack" aria-labelledby="provider-heading">
      <h2 id="provider-heading">Provider</h2>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!data" role="status">Loading…</p>
      <template v-else>
        <p>Gemini Developer API · project pool <code translate="no">{{ data.project_code ?? 'not set' }}</code> ·
          credentials <strong>{{ data.provider_configured ? 'configured' : 'missing' }}</strong> ·
          AI Gateway <strong>{{ data.gateway_enabled ? 'enabled' : 'disabled' }}</strong></p>
        <p v-if="data.last_check" class="muted">Last check {{ formatEpoch(data.last_check.checked_at) }}:
          <span class="status-pill" :class="data.last_check.status === 'pass' ? 'status-pill--success' : 'status-pill--danger'">{{ data.last_check.status === 'pass' ? 'Reachable' : 'Failed' }}</span>
          {{ data.last_check.models.length }} text models available{{ data.last_check.detail ? ' · ' + data.last_check.detail : '' }}</p>
        <p v-else class="muted">The provider has not been checked yet.</p>
        <div class="inline-form"><button class="ui-button-secondary" type="button" :disabled="busy || !data.provider_configured" @click="check">Check connectivity and models</button></div>
        <details v-if="upstream.length"><summary>Available upstream models</summary>
          <div class="table-wrap" tabindex="0"><table class="data-table"><thead><tr><th>Model ID</th><th>Name</th><th>Input tokens</th><th>Output tokens</th><th>Limits</th></tr></thead>
            <tbody><tr v-for="item in upstream" :key="item.name"><td><code translate="no">{{ item.name }}</code></td><td>{{ item.display_name }}</td>
              <td>{{ fmt(item.input_token_limit) }}</td><td>{{ fmt(item.output_token_limit) }}</td>
              <td><button v-if="props.isOwner" class="ui-button-ghost" type="button" @click="editLimit(data.provider_limits.find(l => l.provider_model === item.name) ?? null, item.name)">{{ pools.has(item.name) ? 'Edit limits' : 'Set limits' }}</button></td></tr></tbody></table></div>
        </details>
        <p v-if="message" role="status">{{ message }}</p>
      </template>
    </article>

    <article v-if="data" class="ui-card section-stack" aria-labelledby="aliases-heading">
      <h2 id="aliases-heading">Model aliases</h2>
      <p class="muted">Apps call aliases such as <code translate="no">gemini-a</code>; each alias maps to an upstream model chosen here. Changing a mapping takes effect without a redeploy. Aliases that point at the same upstream model share its provider limits.</p>
      <div v-if="data.items.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>Alias</th><th>Upstream model</th><th>Weight</th><th>Max output</th><th>Reserve</th><th>Availability</th><th>Status</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody><tr v-for="model in data.items" :key="model.model_code">
            <td>{{ model.label }} <small class="muted">(<code translate="no">{{ model.model_code }}</code>, v{{ model.version }})</small></td>
            <td><code translate="no">{{ model.provider_model }}</code><small v-if="model.upstream_listed === false" class="muted"> · not listed by provider</small></td>
            <td>{{ (model.usage_weight / 100).toFixed(2) }}×</td><td>{{ fmt(model.max_output_tokens) }}</td><td>{{ fmt(model.reserve_units) }}</td>
            <td><small>{{ model.app_ids ? 'Apps: ' + model.app_ids.join(', ') : 'All Apps' }}<br>{{ model.plan_ids ? 'Plans: ' + (model.plan_ids.join(', ') || 'none') : 'Any plan' }}</small></td>
            <td><span class="status-pill" :class="model.enabled ? 'status-pill--success' : 'status-pill--primary'">{{ model.enabled ? 'Enabled' : 'Disabled' }}</span></td>
            <td><button v-if="props.isOwner" class="ui-button-ghost" type="button" @click="editAlias(model)">Edit</button></td>
          </tr></tbody></table>
      </div>
      <p v-else class="muted">No aliases yet. Check the provider, set limits for an upstream model, then add an alias.</p>
    </article>

    <form v-if="data && props.isOwner" class="ui-card section-stack" aria-labelledby="alias-form" @submit.prevent="saveAlias">
      <h2 id="alias-form">{{ alias.expected_version ? 'Edit alias' : 'New alias' }}</h2>
      <div class="admin-grid">
        <label>Alias <input v-model="alias.model_code" class="ui-input" required pattern="[a-z][a-z0-9_.\-]{0,63}" :readonly="Boolean(alias.expected_version)" placeholder="gemini-a"></label>
        <label>Display name <input v-model="alias.label" class="ui-input" required maxlength="80"></label>
        <label>Upstream Gemini model <input v-model="alias.provider_model" class="ui-input" required list="upstream-models" pattern="gemini-[A-Za-z0-9._\-]{1,80}"></label>
        <datalist id="upstream-models"><option v-for="item in upstream" :key="item.name" :value="item.name">{{ item.display_name }}</option></datalist>
        <label>Usage weight (%) <input v-model.number="alias.usage_weight" class="ui-input" type="number" min="1" max="100000" required></label>
        <label>Max input (bytes) <input v-model.number="alias.max_input_bytes" class="ui-input" type="number" min="1" max="65536" required></label>
        <label>Max output tokens <input v-model.number="alias.max_output_tokens" class="ui-input" type="number" min="1" max="65536" required></label>
        <label>Reserved units per request <input v-model.number="alias.reserve_units" class="ui-input" type="number" min="1" required></label>
        <label>Input cost per 1M tokens <input v-model.number="alias.input_cost" class="ui-input" type="number" min="0"></label>
        <label>Output cost per 1M tokens <input v-model.number="alias.output_cost" class="ui-input" type="number" min="0"></label>
        <label class="check-row"><input v-model="alias.enabled" type="checkbox" role="switch"> Enabled</label>
      </div>
      <p class="muted">Usage weight scales provider tokens into quota units (100% = one unit per token). Reserved units cap a single request and must cover the weighted maximum. Costs are optional and feed the daily cost cap.</p>
      <fieldset>
        <legend><label class="check-row"><input v-model="alias.restrict_apps" type="checkbox" role="switch"> Limit to specific Apps</label></legend>
        <label v-for="app in data.apps" v-show="alias.restrict_apps" :key="app" class="chip"><input v-model="alias.app_ids" type="checkbox" :value="app"> {{ app }}</label>
      </fieldset>
      <fieldset>
        <legend><label class="check-row"><input v-model="alias.restrict_plans" type="checkbox" role="switch"> Require a subscription plan</label></legend>
        <p v-if="alias.restrict_plans && !data.plans.length" class="muted">No subscription plans exist yet.</p>
        <label v-for="plan in data.plans" v-show="alias.restrict_plans" :key="plan.plan_id" class="chip"><input v-model="alias.plan_ids" type="checkbox" :value="plan.plan_id"> {{ plan.name }} ({{ plan.app_id }})</label>
      </fieldset>
      <label>Audit reason <input v-model="alias.reason" class="ui-input" required minlength="3" maxlength="300"></label>
      <div class="inline-form">
        <button class="ui-button-primary" type="submit" :disabled="busy">Save alias</button>
        <button v-if="alias.expected_version" class="ui-button-ghost" type="button" @click="alias = blankAlias()">Cancel</button>
      </div>
    </form>

    <article v-if="data" class="ui-card section-stack" aria-labelledby="limits-heading">
      <h2 id="limits-heading">Provider limits</h2>
      <p class="muted">Limits apply per upstream model in this project and are shared by every alias that maps to it.</p>
      <div v-if="data.provider_limits.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>Upstream model</th><th>Requests / min</th><th>Tokens / min</th><th>Requests / day</th><th>Concurrency</th><th>Daily tokens</th><th>Daily cost</th><th>Aliases</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody><tr v-for="item in data.provider_limits" :key="item.project_code + item.provider_model">
            <td><code translate="no">{{ item.provider_model }}</code></td><td>{{ fmt(item.rate_rpm) }}</td><td>{{ fmt(item.rate_tpm) }}</td><td>{{ fmt(item.rate_rpd) }}</td>
            <td>{{ fmt(item.concurrency) }}</td><td>{{ fmt(item.daily_token_cap) }}</td><td>{{ fmt(item.daily_cost_cap) }}</td><td>{{ item.aliases }}</td>
            <td><button v-if="props.isOwner" class="ui-button-ghost" type="button" @click="editLimit(item)">Edit</button></td>
          </tr></tbody></table>
      </div>
      <p v-else class="muted">No provider limits yet.</p>
      <form v-if="props.isOwner" class="section-stack" @submit.prevent="saveLimit">
        <div class="admin-grid">
          <label>Upstream Gemini model <input v-model="limit.provider_model" class="ui-input" required list="upstream-models" pattern="gemini-[A-Za-z0-9._\-]{1,80}"></label>
          <label>Requests / minute <input v-model.number="limit.rate_rpm" class="ui-input" type="number" min="1" required></label>
          <label>Tokens / minute <input v-model.number="limit.rate_tpm" class="ui-input" type="number" min="1" required></label>
          <label>Requests / day <input v-model.number="limit.rate_rpd" class="ui-input" type="number" min="1" required></label>
          <label>Concurrent requests <input v-model.number="limit.concurrency" class="ui-input" type="number" min="1" max="1000" required></label>
          <label>Daily token cap (optional) <input v-model.number="limit.daily_token_cap" class="ui-input" type="number" min="1"></label>
          <label>Daily cost cap (optional) <input v-model.number="limit.daily_cost_cap" class="ui-input" type="number" min="1"></label>
        </div>
        <label>Audit reason <input v-model="limit.reason" class="ui-input" required minlength="3" maxlength="300"></label>
        <div class="inline-form"><button class="ui-button-primary" type="submit" :disabled="busy">Save limits</button></div>
      </form>
    </article>

    <article v-if="data" class="ui-card section-stack" aria-labelledby="usage-heading">
      <h2 id="usage-heading">Token usage and metering (last 7 days)</h2>
      <div v-if="data.usage_7d.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>Alias</th><th>Requests</th><th>Succeeded</th><th>Failed</th><th>Pending</th><th>Input</th><th>Output</th><th>Thinking</th><th>Total tokens</th><th>Billed units</th></tr></thead>
          <tbody><tr v-for="row in data.usage_7d" :key="row.model_code"><td><code translate="no">{{ row.model_code }}</code></td><td>{{ fmt(row.requests) }}</td><td>{{ fmt(row.succeeded) }}</td>
            <td>{{ fmt(row.failed) }}</td><td>{{ fmt(row.unknown) }}</td><td>{{ fmt(row.input_tokens) }}</td><td>{{ fmt(row.output_tokens) }}</td><td>{{ fmt(row.thinking_tokens) }}</td>
            <td>{{ fmt(row.total_tokens) }}</td><td>{{ fmt(row.billed_units) }}</td></tr></tbody></table>
      </div>
      <p v-else class="muted">No AI usage recorded in the last 7 days.</p>
      <details v-if="facts.length"><summary>Recent requests</summary>
        <div class="table-wrap" tabindex="0"><table class="data-table"><thead><tr><th>Time</th><th>App</th><th>Alias</th><th>Result</th><th>Tokens</th><th>Billed</th></tr></thead>
          <tbody><tr v-for="fact in facts" :key="fact.app_id + fact.operation_id"><td>{{ formatEpoch(fact.recorded_at) }}</td><td>{{ fact.app_id }}</td><td><code translate="no">{{ fact.model_code }}</code></td>
            <td>{{ resultLabels[fact.result] ?? fact.result }}</td><td>{{ fmt(fact.total_tokens) }}</td><td>{{ fmt(fact.billed_units) }}</td></tr></tbody></table></div>
      </details>
    </article>
  </section>
</template>
