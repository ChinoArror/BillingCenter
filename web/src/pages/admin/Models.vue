<script setup lang="ts">
import { useFieldErrors } from '../../lib/forms';
import { computed, onMounted, ref } from 'vue';
import { AlertTriangle, BrainCircuit, CheckCircle2, Info, Plus, RefreshCw } from '@lucide/vue';
import { adminGet, adminSend, describeError } from '../../lib/admin-api';
import { hasScope, isOwner } from '../../lib/session';
import { count, dateTime, relative } from '../../lib/format';
import { credits, creditsToUnits, unitsToInput } from '../../lib/credits';
import { loadApps, appName, type AdminApp } from '../../lib/admin-data';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiField from '../../components/ui/UiField.vue';
import AppPicker from '../../components/ui/AppPicker.vue';
import EntityPicker, { type EntityOption } from '../../components/ui/EntityPicker.vue';

type Model = { model_code: string; label: string; project_code: string; provider_model: string; max_input_bytes: number; max_output_tokens: number; reserve_units: number; enabled: boolean;
  usage_weight: number; app_ids: string[] | null; plan_ids: string[] | null; input_cost_per_mtok: number | null; output_cost_per_mtok: number | null; version: number; upstream_listed: boolean | null; updated_at: number | null };
type Limit = { project_code: string; provider_model: string; rate_rpm: number; rate_tpm: number; rate_rpd: number; concurrency: number; daily_token_cap: number | null; daily_cost_cap: number | null; aliases: number };
type Upstream = { name: string; display_name: string; input_token_limit: number | null; output_token_limit: number | null };
type Usage = { model_code: string; requests: number; succeeded: number; failed: number; unknown: number; input_tokens: number | null; output_tokens: number | null; thinking_tokens: number | null; total_tokens: number | null; billed_units: number | null; estimated_cost_micros: number | null };
type Fact = { app_id: string; operation_id: string; model_code: string; recorded_at: number; result: string; total_tokens: number | null; billed_units: number | null };
type Overview = { gateway_enabled: boolean; provider_configured: boolean; project_code: string | null; items: Model[]; provider_limits: Limit[];
  last_check: { checked_at: number; status: string; detail: string | null; models: Upstream[] } | null; usage_7d: Usage[]; plans: { plan_id: string; app_id: string; name: string; state: string }[]; apps: string[];
  cost_settings: { currency: string | null; updated_at?: number }; recent_24h: { succeeded: number; failed: number; unknown: number; last_bucket: number | null } | null };
const data = ref<Overview | null>(null);
const facts = ref<Fact[]>([]);
const apps = ref<AdminApp[]>([]);
const error = ref('');
const tab = ref<'overview' | 'aliases' | 'limits' | 'usage'>('overview');
const costCurrency = computed(() => data.value?.cost_settings?.currency ?? null);
// Stored integers are micro-units of the cost currency; forms accept and show ordinary currency amounts.
const fromMicros = (value: number | null) => value === null ? '' : String(value / 1_000_000);
const toMicros = (value: string | number) => value === '' || value === null ? null : Math.round(Number(value) * 1_000_000);
function costLabel(micros: number | null, digits = 6) {
  if (micros === null || micros === undefined) return '—';
  if (!costCurrency.value) return `${count(micros)} (unit not confirmed)`;
  return new Intl.NumberFormat('en', { style: 'currency', currency: costCurrency.value, minimumFractionDigits: 2, maximumFractionDigits: digits }).format(micros / 1_000_000);
}
const legacyCosts = computed(() => !costCurrency.value && ((data.value?.items ?? []).some(m => m.input_cost_per_mtok !== null || m.output_cost_per_mtok !== null) || (data.value?.provider_limits ?? []).some(l => l.daily_cost_cap !== null)));
const currencyForm = ref({ currency: '', reason: '' });
const currencyError = ref('');
async function saveCurrency() {
  const code = currencyForm.value.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) { currencyError.value = 'Enter a three-letter ISO 4217 code, for example USD.'; return; }
  if (currencyForm.value.reason.trim().length < 3) { currencyError.value = 'Enter an audit reason of at least 3 characters.'; return; }
  currencyError.value = ''; busy.value = true;
  const result = await adminSend('/v1/admin/ai/cost-currency', 'POST', { currency: code, reason: currencyForm.value.reason.trim() });
  busy.value = false;
  if (!result.ok) { currencyError.value = explain(result.code); return; }
  toast(`Provider costs are now recorded in ${code}.`); currencyForm.value = { currency: '', reason: '' }; await load();
}
const checking = ref(false);
const busy = ref(false);
const errors = useFieldErrors();
const errorsMap: Record<string, string> = { provider_limits_required: 'Set shared limits for this upstream model first (Limits tab). Aliases of the same model share them.', model_version_conflict: 'This alias changed in the meantime. Reopen it.',
  invalid_model: 'Check the alias fields. Alias codes use lowercase letters, digits, dots, hyphens or underscores; upstream models start with “gemini-”.', invalid_provider_limits: 'Enter positive whole numbers for every limit.',
  provider_not_configured: 'The Gemini provider isn’t configured for this deployment.', check_rate_limited: 'A check ran moments ago. Try again in 30 seconds.' };
const explain = (code: string) => errorsMap[code] ?? describeError(code);
const verified = computed(() => data.value?.last_check?.status === 'pass' ? data.value.last_check : null);
const upstream = computed(() => verified.value?.models ?? []);
const checkFailed = computed(() => data.value?.last_check && data.value.last_check.status !== 'pass');
const detailText = (detail: string | null) => !detail ? 'No details were returned.' : detail === 'provider_unreachable' ? 'Aryuki couldn’t reach the provider (network or configuration problem). The model list is unknown — not empty.'
  : detail.startsWith('provider_http_') ? `The provider answered with HTTP ${detail.slice(14)}. ${detail.endsWith('401') || detail.endsWith('403') ? 'The API key may be invalid or lack access.' : 'Try again later.'}` : detail.replace(/_/g, ' ');

async function load() {
  const [overview, usage] = await Promise.all([adminGet<Overview>('/v1/admin/ai/models'), adminGet<{ items: Fact[] }>('/v1/admin/ai/usage')]);
  if (overview.ok) data.value = overview.data; else error.value = explain(overview.code);
  if (usage.ok) facts.value = usage.data.items.slice(0, 50);
}
async function check() {
  checking.value = true;
  const result = await adminSend<{ status: string; models: Upstream[]; detail: string | null }>('/v1/admin/ai/check', 'POST', {});
  checking.value = false;
  if (!result.ok) toast(explain(result.code), 'error');
  else if (result.data.status === 'pass') toast(`Check passed: the provider listed ${result.data.models.length} text models just now.`);
  else toast('Provider check failed: ' + detailText(result.data.detail), 'error', { ms: 10000 });
  await load();
}

// Alias drawer
const aliasOpen = ref(false);
const aliasEditing = ref<Model | null>(null);
const manual = ref(false);
const blankAlias = () => ({ model_code: '', label: '', provider_model: null as string | null, manual_model: '', usage_weight: 100, max_input_bytes: 16384, max_output_tokens: 2048, reserve: '' as string, enabled: false,
  restrict_apps: false, app_ids: [] as string[], restrict_plans: false, plan_ids: [] as string[], input_cost: '' as string | number, output_cost: '' as string | number, reason: '' });
const alias = ref(blankAlias());
// Requests are charged at the token prices in US dollars (1 AI credit = US$1). The amount held before a request must
// cover the most it can cost: the input limit (bytes, never fewer than tokens) and the longest answer at these prices.
const priceMicros = (value: string | number) => value === '' || value === null ? null : Math.round(Number(value) * 1_000_000);
const maxCost = computed(() => {
  const input = priceMicros(alias.value.input_cost); const output = priceMicros(alias.value.output_cost);
  if (input === null || output === null || !(input >= 0) || !(output >= 0)) return null;
  return Math.ceil((alias.value.max_input_bytes * input + alias.value.max_output_tokens * output) / 1_000_000);
});
const answerCost = computed(() => { const output = priceMicros(alias.value.output_cost); return output === null ? null : Math.ceil(1000 * output / 1_000_000); });
async function searchUpstream(query: string): Promise<EntityOption[]> {
  const q = query.toLowerCase();
  const pools = new Set((data.value?.provider_limits ?? []).map(item => item.provider_model));
  return upstream.value.filter(item => !q || item.name.includes(q) || item.display_name.toLowerCase().includes(q))
    .map(item => ({ id: item.name, label: item.display_name, sub: `${item.name} · input ${count(item.input_token_limit)} / output ${count(item.output_token_limit)} tokens`, meta: pools.has(item.name) ? 'Limits set' : 'No limits yet' }));
}
function openAlias(model: Model | null) {
  aliasEditing.value = model; errors.value = {};
  alias.value = model ? { ...blankAlias(), model_code: model.model_code, label: model.label, provider_model: model.provider_model, usage_weight: model.usage_weight, max_input_bytes: model.max_input_bytes,
    max_output_tokens: model.max_output_tokens, reserve: unitsToInput(model.reserve_units), enabled: model.enabled, restrict_apps: model.app_ids !== null, app_ids: [...(model.app_ids ?? [])],
    restrict_plans: model.plan_ids !== null, plan_ids: [...(model.plan_ids ?? [])], input_cost: costCurrency.value ? fromMicros(model.input_cost_per_mtok) : (model.input_cost_per_mtok ?? ''), output_cost: costCurrency.value ? fromMicros(model.output_cost_per_mtok) : (model.output_cost_per_mtok ?? '') } : blankAlias();
  manual.value = !!model && !upstream.value.some(item => item.name === model.provider_model);
  if (manual.value && model) alias.value.manual_model = model.provider_model;
  aliasOpen.value = true;
}
async function saveAlias() {
  const a = alias.value; const e: Record<string, string> = {};
  const providerModel = manual.value ? a.manual_model.trim() : a.provider_model;
  if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(a.model_code)) e.code = 'Start with a letter; lowercase letters, digits, dots, hyphens or underscores.';
  if (!a.label.trim()) e.label = 'Enter a display name.';
  if (!providerModel || !/^gemini-[A-Za-z0-9._-]{1,80}$/.test(providerModel)) e.model = manual.value ? 'Enter a Gemini model ID such as gemini-2.5-flash.' : 'Choose an upstream model.';
  if (!(a.max_input_bytes >= 1 && a.max_input_bytes <= 65536)) e.input = 'Enter 1–65536 bytes.';
  if (!(a.max_output_tokens >= 1 && a.max_output_tokens <= 65536)) e.output = 'Enter 1–65536 tokens.';
  // Requests are charged at these prices, so both are required; each missing one is flagged on its own field.
  const missing = (value: string | number) => value === '' || value === null || value === undefined || !(Number(value) >= 0);
  if (missing(a.input_cost)) e.cost = 'Enter the input price in US dollars, for example 0.30.';
  if (missing(a.output_cost)) e.cost_output = 'Enter the output price in US dollars, for example 2.50.';
  if (maxCost.value !== null && (!creditsToUnits(a.reserve) || creditsToUnits(a.reserve)! < maxCost.value)) e.reserve = `Hold at least US$${credits(maxCost.value, 6)} so the largest request is covered.`;
  if (a.restrict_apps && !a.app_ids.length) e.apps = 'Choose at least one App, or turn the restriction off.';
  if (a.reason.trim().length < 3) e.reason = 'Enter an audit reason of at least 3 characters.';
  errors.value = e; if (Object.keys(e).length) return;
  busy.value = true;
  const result = await adminSend<{ version: number }>('/v1/admin/ai/models', 'POST', { model_code: a.model_code, label: a.label.trim(), provider_model: providerModel, max_input_bytes: a.max_input_bytes,
    max_output_tokens: a.max_output_tokens, reserve_units: creditsToUnits(a.reserve) ?? 0, usage_weight: a.usage_weight, enabled: a.enabled, app_ids: a.restrict_apps ? a.app_ids : null, plan_ids: a.restrict_plans ? a.plan_ids : null,
    input_cost_per_mtok: costCurrency.value ? toMicros(a.input_cost) : (a.input_cost === '' ? null : Number(a.input_cost)),
    output_cost_per_mtok: costCurrency.value ? toMicros(a.output_cost) : (a.output_cost === '' ? null : Number(a.output_cost)), reason: a.reason.trim(), expected_version: aliasEditing.value?.version ?? 0 });
  busy.value = false;
  if (!result.ok) { errors.value = { reason: explain(result.code) }; return; }
  toast(`Alias saved (version ${result.data.version}). It applies to new requests immediately.`);
  aliasOpen.value = false; await load();
}

// Limits drawer
const limitOpen = ref(false);
const limitForm = ref({ provider_model: null as string | null, rate_rpm: null as number | null, rate_tpm: null as number | null, rate_rpd: null as number | null, concurrency: 4 as number | null, daily_token_cap: null as number | null, daily_cost_cap: null as number | null, cost_cap_amount: '' as string | number, reason: '' });
function openLimit(item: Limit | null, model: string | null = null) {
  errors.value = {};
  limitForm.value = item ? { provider_model: item.provider_model, rate_rpm: item.rate_rpm, rate_tpm: item.rate_tpm, rate_rpd: item.rate_rpd, concurrency: item.concurrency, daily_token_cap: item.daily_token_cap, daily_cost_cap: item.daily_cost_cap,
      cost_cap_amount: costCurrency.value ? fromMicros(item.daily_cost_cap) : (item.daily_cost_cap ?? ''), reason: '' }
    : { provider_model: model, rate_rpm: null, rate_tpm: null, rate_rpd: null, concurrency: 4, daily_token_cap: null, daily_cost_cap: null, cost_cap_amount: '', reason: '' };
  limitOpen.value = true;
}
async function saveLimit() {
  const l = limitForm.value; const e: Record<string, string> = {};
  if (!l.provider_model) e.model = 'Choose the upstream model.';
  for (const key of ['rate_rpm', 'rate_tpm', 'rate_rpd', 'concurrency'] as const) if (!(Number.isSafeInteger(l[key]) && (l[key] ?? 0) > 0)) e[key] = 'Enter a whole number greater than 0.';
  if (l.reason.trim().length < 3) e.reason = 'Enter an audit reason of at least 3 characters.';
  errors.value = e; if (Object.keys(e).length) return;
  busy.value = true;
  const cap = costCurrency.value ? toMicros(l.cost_cap_amount) : (l.cost_cap_amount === '' ? null : Number(l.cost_cap_amount));
  const { cost_cap_amount: _amount, ...rest } = l;
  const result = await adminSend('/v1/admin/ai/limits', 'POST', { ...rest, daily_token_cap: l.daily_token_cap || null, daily_cost_cap: cap || null, reason: l.reason.trim() });
  busy.value = false;
  if (!result.ok) { errors.value = { reason: explain(result.code) }; return; }
  toast('Shared limits saved.'); limitOpen.value = false; await load();
}
const planOptions = computed(() => (data.value?.plans ?? []).map(plan => ({ id: plan.plan_id, label: plan.name, sub: appName(apps.value, plan.app_id) + ' · ' + plan.state })));
const searchPlans = async (query: string) => planOptions.value.filter(option => !query || option.label.toLowerCase().includes(query.toLowerCase()));
const resultLabels: Record<string, string> = { succeeded: 'Succeeded', failed: 'Failed (not charged)', unknown: 'Pending reconciliation' };
onMounted(async () => { await load(); apps.value = await loadApps().catch(() => []); if (new URLSearchParams(location.search).get('tab') === 'aliases') tab.value = 'aliases'; });
</script>

<template>
  <PageHeader title="AI models" description="Which upstream Gemini models Apps can use through aliases, the limits they share, and how much they are used.">
    <button v-if="hasScope('operations:read')" type="button" class="btn btn-secondary" :disabled="checking || !data?.provider_configured" @click="check"><RefreshCw :size="15" aria-hidden="true" />{{ checking ? 'Checking…' : 'Check provider now' }}</button>
  </PageHeader>
  <p v-if="error" class="callout" data-tone="danger" role="alert">{{ error }}</p>
  <div v-else-if="!data" class="stack-sm"><span v-for="n in 3" :key="n" class="skeleton" style="height:56px" /></div>
  <template v-else>
    <nav class="tabs" role="tablist" aria-label="AI model sections">
      <button v-for="[id, label] in [['overview', 'Provider'], ['aliases', 'Aliases (' + data.items.length + ')'], ['limits', 'Shared limits (' + data.provider_limits.length + ')'], ['usage', 'Usage']]" :key="id" type="button" class="tab" role="tab" :aria-selected="tab === id" @click="tab = id as typeof tab">{{ label }}</button>
    </nav>
    <section v-if="tab === 'overview'" class="stack">
      <ol class="status-steps" aria-label="AI provider status">
        <li :data-state="data.provider_configured ? 'ok' : 'bad'"><span class="status-step-label">Configured</span><strong>{{ data.provider_configured ? 'Credentials set' : 'Credentials missing' }}</strong><span>Project pool <span class="mono">{{ data.project_code ?? 'not set' }}</span>. Says nothing about whether requests succeed.</span></li>
        <li :data-state="data.gateway_enabled ? 'ok' : 'off'"><span class="status-step-label">Enabled</span><strong>{{ data.gateway_enabled ? 'Gateway on' : 'Gateway off' }}</strong><span>Deployment setting. When off, Apps receive “AI unavailable”.</span></li>
        <li :data-state="!data.last_check ? 'unknown' : data.last_check.status === 'pass' ? 'ok' : 'bad'"><span class="status-step-label">Reachable</span><strong>{{ !data.last_check ? 'Never checked' : data.last_check.status === 'pass' ? 'Last check passed' : 'Last check failed' }}</strong><span>{{ data.last_check ? relative(data.last_check.checked_at) + '. A past result, not a live signal.' : 'Run a check to find out.' }}</span></li>
        <li :data-state="!data.recent_24h || !(data.recent_24h.succeeded + data.recent_24h.failed) ? 'unknown' : data.recent_24h.failed ? (data.recent_24h.succeeded ? 'warn' : 'bad') : 'ok'"><span class="status-step-label">Healthy</span>
          <strong>{{ !data.recent_24h || !(data.recent_24h.succeeded + data.recent_24h.failed) ? 'Unknown' : data.recent_24h.failed ? (data.recent_24h.succeeded ? 'Some requests failing' : 'Requests failing') : 'Requests succeeding' }}</strong>
          <span>{{ data.recent_24h && (data.recent_24h.succeeded + data.recent_24h.failed) ? `Last 24 hours: ${count(data.recent_24h.succeeded)} succeeded, ${count(data.recent_24h.failed)} failed${data.recent_24h.unknown ? ', ' + count(data.recent_24h.unknown) + ' unconfirmed' : ''}.` : 'No requests in the last 24 hours, so health can’t be judged.' }}</span></li>
      </ol>
      <div v-if="!data.last_check" class="callout" data-tone="neutral"><Info :size="18" aria-hidden="true" /><div class="callout-body"><strong>Not checked yet</strong><span>Run a provider check to verify connectivity and load the current model list.</span></div></div>
      <div v-else-if="verified" class="callout" data-tone="success"><CheckCircle2 :size="18" aria-hidden="true" /><div class="callout-body"><strong>Last check passed · {{ upstream.length }} text models listed</strong><span>Checked {{ relative(verified.checked_at) }} ({{ dateTime(verified.checked_at) }}). This list is used by the model picker. A passing check shows the provider answered then; it doesn’t guarantee later requests succeed.</span></div></div>
      <div v-else class="callout" data-tone="danger"><AlertTriangle :size="18" aria-hidden="true" /><div class="callout-body"><strong>Last check failed {{ relative(data.last_check.checked_at) }}</strong><span>{{ detailText(data.last_check.detail) }}</span>
        <span class="subtle-text">Aliases keep their configured upstream models, but their requests may fail until the provider can be reached again; see Healthy above. New aliases need a manually entered model ID until a check succeeds.</span></div></div>
      <div v-if="upstream.length" class="table-wrap"><table class="table"><caption class="sr-only">Verified upstream models</caption><thead><tr><th>Model</th><th class="num">Input limit</th><th class="num">Output limit</th><th>Shared limits</th></tr></thead>
        <tbody><tr v-for="item in upstream" :key="item.name"><td><div class="cell-main"><span>{{ item.display_name }}</span><span class="mono">{{ item.name }}</span></div></td><td class="num">{{ count(item.input_token_limit) }}</td><td class="num">{{ count(item.output_token_limit) }}</td>
          <td><button v-if="isOwner" type="button" class="btn btn-ghost btn-sm" @click="openLimit(data.provider_limits.find(l => l.provider_model === item.name) ?? null, item.name)">{{ data.provider_limits.some(l => l.provider_model === item.name) ? 'Edit limits' : 'Set limits' }}</button><span v-else class="subtle-text">{{ data.provider_limits.some(l => l.provider_model === item.name) ? 'Set' : '—' }}</span></td></tr></tbody></table></div>
    </section>

    <section v-else-if="tab === 'aliases'" class="stack">
      <div class="row-between"><p class="muted">Apps call an alias (for example <code class="code-inline">gemini-a</code>); you choose which upstream model it uses. Changes apply without a redeploy.</p>
        <button v-if="isOwner" type="button" class="btn btn-primary btn-sm" @click="openAlias(null)"><Plus :size="15" aria-hidden="true" />New alias</button></div>
      <EmptyState v-if="!data.items.length" :icon="BrainCircuit" title="No aliases yet" description="Check the provider, set shared limits for an upstream model, then create an alias Apps can call." />
      <div v-else class="table-wrap"><table class="table">
        <thead><tr><th>Alias</th><th>Upstream model</th><th class="num">Weight</th><th class="num">Max output</th><th>Who can use it</th><th>Alias</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="model in data.items" :key="model.model_code">
          <td><div class="cell-main"><span>{{ model.label }}</span><span class="mono">{{ model.model_code }} · v{{ model.version }}</span></div></td>
          <td><span class="mono">{{ model.provider_model }}</span><div v-if="model.upstream_listed === false" class="badge" data-tone="warning">Not in the verified list</div></td>
          <td class="num">{{ (model.usage_weight / 100).toFixed(2) }}×</td><td class="num">{{ count(model.max_output_tokens) }}</td>
          <td class="subtle-text">{{ model.app_ids ? model.app_ids.map(id => appName(apps, id)).join(', ') : 'All Apps' }}<br>{{ model.plan_ids ? 'Plans: ' + (model.plan_ids.join(', ') || 'none') : 'No plan required' }}</td>
          <td><StatusBadge :status="model.enabled ? 'enabled' : 'disabled'" /></td>
          <td class="actions"><button v-if="isOwner" type="button" class="btn btn-secondary btn-sm" @click="openAlias(model)">Edit</button></td>
        </tr></tbody></table></div>
    </section>

    <section v-else-if="tab === 'limits'" class="stack">
      <div class="row-between"><p class="muted">Limits apply per upstream model and are shared by every alias that maps to it.</p><button v-if="isOwner" type="button" class="btn btn-primary btn-sm" @click="openLimit(null)"><Plus :size="15" aria-hidden="true" />Set limits</button></div>
      <EmptyState v-if="!data.provider_limits.length" title="No shared limits yet" description="Set limits for each upstream model you want aliases to use." />
      <div v-else class="table-wrap"><table class="table">
        <thead><tr><th>Upstream model</th><th class="num">Requests / min</th><th class="num">Tokens / min</th><th class="num">Requests / day</th><th class="num">Parallel</th><th class="num">Daily tokens</th><th class="num">Daily cost</th><th class="num">Aliases</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="item in data.provider_limits" :key="item.provider_model"><td class="mono">{{ item.provider_model }}</td><td class="num">{{ count(item.rate_rpm) }}</td><td class="num">{{ count(item.rate_tpm) }}</td><td class="num">{{ count(item.rate_rpd) }}</td>
          <td class="num">{{ count(item.concurrency) }}</td><td class="num">{{ item.daily_token_cap ? count(item.daily_token_cap) : 'No cap' }}</td><td class="num">{{ item.daily_cost_cap ? costLabel(item.daily_cost_cap, 2) : 'No cap' }}</td><td class="num">{{ item.aliases }}</td>
          <td class="actions"><button v-if="isOwner" type="button" class="btn btn-secondary btn-sm" @click="openLimit(item)">Edit</button></td></tr></tbody></table></div>
    </section>

    <section v-else class="stack">
      <div class="unit-glossary" aria-label="How AI usage is measured">
        <div><strong>Tokens</strong><span>Counted by the provider: input, output and thinking.</span></div>
        <div><strong>Usage units</strong><span>Tokens × the alias weight ÷ 100. The 5-hour and weekly allowances are measured in usage units.</span></div>
        <div><strong>Extra AI Credits</strong><span>A separate balance in the same usage units (1 credit = 1 usage unit), used only after an allowance runs out.</span></div>
        <div><strong>Provider cost</strong><span>An estimate in {{ costCurrency ?? 'the provider cost currency (not set yet)' }} from the alias token prices. It never charges anyone.</span></div>
      </div>
      <section class="panel">
        <div class="panel-head"><div><h2>Provider cost currency</h2><p>{{ costCurrency ? `Alias token prices and daily cost caps are recorded in ${costCurrency}.` : 'Not set. Choose the currency your provider invoices in before entering token prices or a daily cost cap.' }}</p></div></div>
        <div class="panel-body stack-sm">
          <p v-if="legacyCosts" class="callout" data-tone="warning"><AlertTriangle :size="16" aria-hidden="true" /><span>Some aliases or limits already have cost values that were entered without a currency. They are shown as “unit not confirmed”. After you set the currency, check each value and re-enter it as an amount in that currency.</span></p>
          <form v-if="isOwner && !costCurrency" class="form-grid" @submit.prevent="saveCurrency">
            <UiField label="Currency (ISO 4217)" hint="For example USD." required v-slot="{ id, describedby }"><input :id="id" v-model="currencyForm.currency" class="input mono" maxlength="3" autocapitalize="characters" :aria-describedby="describedby" style="max-width:8rem"></UiField>
            <UiField label="Audit reason" hint="Example: “Provider invoices in USD”." required v-slot="{ id, describedby }"><input :id="id" v-model="currencyForm.reason" data-suggest="Provider invoice currency updated" class="input" maxlength="300" :aria-describedby="describedby"></UiField>
            <div><button type="submit" class="btn btn-primary" :disabled="busy">Set currency</button></div>
          </form>
          <p v-if="currencyError" class="field-error" role="alert">{{ currencyError }}</p>
        </div>
      </section>
      <h2 style="font-size:var(--text-lg)">Last 7 days by alias</h2>
      <EmptyState v-if="!data.usage_7d.length" title="No AI usage in the last 7 days" />
      <div v-else class="table-wrap"><table class="table"><thead><tr><th>Alias</th><th class="num">Requests</th><th class="num">Succeeded</th><th class="num">Failed</th><th class="num">Pending</th><th class="num">Input tokens</th><th class="num">Output tokens</th><th class="num">Thinking tokens</th><th class="num">Usage units</th><th class="num">Est. provider cost</th></tr></thead>
        <tbody><tr v-for="row in data.usage_7d" :key="row.model_code"><td class="mono">{{ row.model_code }}</td><td class="num">{{ count(row.requests) }}</td><td class="num">{{ count(row.succeeded) }}</td><td class="num">{{ count(row.failed) }}</td><td class="num">{{ count(row.unknown) }}</td>
          <td class="num">{{ count(row.input_tokens) }}</td><td class="num">{{ count(row.output_tokens) }}</td><td class="num">{{ count(row.thinking_tokens) }}</td><td class="num">{{ count(row.billed_units) }}</td><td class="num">{{ costLabel(row.estimated_cost_micros, 4) }}</td></tr></tbody></table></div>
      <p class="subtle-text">Estimated cost uses the token prices configured now, not the prices at the time of each request.</p>
      <h2 style="font-size:var(--text-lg)">Recent requests</h2>
      <p v-if="!facts.length" class="muted">No requests recorded.</p>
      <div v-else class="table-wrap"><table class="table"><thead><tr><th>Time</th><th>App</th><th>Alias</th><th>Result</th><th class="num">Tokens</th><th class="num">Usage units</th></tr></thead>
        <tbody><tr v-for="fact in facts" :key="fact.app_id + fact.operation_id"><td class="nowrap subtle-text">{{ dateTime(fact.recorded_at) }}</td><td>{{ appName(apps, fact.app_id) }}</td><td class="mono">{{ fact.model_code }}</td><td>{{ resultLabels[fact.result] ?? fact.result }}</td><td class="num">{{ count(fact.total_tokens) }}</td><td class="num">{{ count(fact.billed_units) }}</td></tr></tbody></table></div>
    </section>
  </template>

  <UiDrawer :open="aliasOpen" size="lg" :title="aliasEditing ? 'Edit alias ' + aliasEditing.model_code : 'New alias'" description="Owner only. Changes apply to new requests immediately." :busy="busy" :dirty="aliasOpen && !aliasEditing && !!alias.model_code" @close="aliasOpen = false">
    <div class="form-grid">
      <UiField label="Alias code" :hint="aliasEditing ? 'Permanent.' : 'What Apps call, for example gemini-a. Permanent once created.'" required :error="errors.code" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="alias.model_code" class="input mono" :readonly="!!aliasEditing" placeholder="gemini-a" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      <UiField label="Display name" required :error="errors.label" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="alias.label" class="input" maxlength="80" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
    </div>
    <UiField label="Upstream model" :hint="verified ? 'From the list verified ' + relative(verified.checked_at) + '.' : checkFailed ? 'The last provider check failed, so no verified list is available.' : 'Run a provider check to load the verified list.'" required :error="errors.model" v-slot="{ id, describedby, invalid }">
      <EntityPicker v-if="!manual" v-model="alias.provider_model" :search="searchUpstream" placeholder="Search verified models" :input-id="id" :describedby="describedby" :invalid="invalid" :resolved="alias.provider_model ? [{ id: alias.provider_model, label: alias.provider_model }] : []" :empty-text="upstream.length ? 'No verified models match.' : 'No verified model list. Run a provider check, or enter an ID manually.'" />
      <input v-else :id="id" v-model="alias.manual_model" class="input mono" placeholder="gemini-2.5-flash" :aria-describedby="describedby" :aria-invalid="invalid">
    </UiField>
    <label class="check"><input v-model="manual" type="checkbox"><span class="check-copy"><span>Enter a model ID manually</span><small>Only for models not yet in the verified list. The provider rejects IDs it doesn’t know.</small></span></label>
    <section class="form-section"><h3>Metering</h3>
      <div class="form-grid">
        <UiField label="Max output tokens" hint="Longest answer per request (1–65536)." required :error="errors.output" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.number="alias.max_output_tokens" class="input" type="number" min="1" max="65536" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
        <UiField label="Max input size (bytes)" hint="Request text size limit, measured in bytes not tokens (1–65536)." required :error="errors.input" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.number="alias.max_input_bytes" class="input" type="number" min="1" max="65536" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
        <UiField label="Held per request (US$)" :hint="maxCost === null ? 'Enter the token prices below first.' : 'Held before a request and settled at the actual cost. At least US$' + credits(maxCost, 6) + ' covers the largest request.'" required :error="errors.reserve" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="alias.reserve" class="input" inputmode="decimal" :placeholder="maxCost === null ? 'US$' : String(maxCost / 1_000_000)" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      </div>
      <p class="subtle-text">Requests are charged at their actual token cost in US dollars (1 AI credit = US$1).<template v-if="answerCost !== null"> Example: an answer of 1,000 output tokens costs US${{ credits(answerCost, 6) }}.</template></p>
    </section>
    <section class="form-section"><h3>Provider cost <span class="field-tag">Optional</span></h3>
      <p class="subtle-text">What the provider charges you per 1 million tokens. Used for cost estimates and the daily cost cap in Shared limits; it never charges anyone.</p>
      <p v-if="!costCurrency" class="callout" data-tone="neutral"><Info :size="16" aria-hidden="true" /><span>Set the provider cost currency on the Usage tab before entering prices. {{ alias.input_cost !== '' || alias.output_cost !== '' ? 'The existing values below were entered without a currency and are kept unchanged.' : '' }}</span></p>
      <div class="form-grid">
        <UiField :label="costCurrency ? `Input price per 1M tokens (${costCurrency})` : 'Input price per 1M tokens (unit not confirmed)'" :hint="costCurrency ? 'For example 0.075.' : undefined" required :error="errors.cost" v-slot="{ id, describedby }"><input :id="id" v-model="alias.input_cost" class="input" type="number" min="0" :step="costCurrency ? '0.000001' : '1'" :disabled="!costCurrency" :aria-describedby="describedby"></UiField>
        <UiField :label="costCurrency ? `Output price per 1M tokens (${costCurrency})` : 'Output price per 1M tokens (unit not confirmed)'" hint="Thinking tokens count as output." required :error="errors.cost_output" v-slot="{ id, describedby }"><input :id="id" v-model="alias.output_cost" class="input" type="number" min="0" :step="costCurrency ? '0.000001' : '1'" :disabled="!costCurrency" :aria-describedby="describedby"></UiField>
      </div>
    </section>
    <section class="form-section"><h3>Availability</h3>
      <label class="switch-row" style="padding:0"><span class="switch-row-copy"><strong>Restrict to specific Apps</strong><span>When off, every App with AI access can call this alias.</span></span><input v-model="alias.restrict_apps" type="checkbox" role="switch" class="switch"></label>
      <UiField v-if="alias.restrict_apps" label="Apps" required :error="errors.apps" v-slot="{ id, describedby, invalid }"><AppPicker v-model="alias.app_ids" multiple :apps="apps" :input-id="id" :describedby="describedby" :invalid="invalid" /></UiField>
      <label class="switch-row" style="padding:0"><span class="switch-row-copy"><strong>Require a subscription plan</strong><span>Only people on the chosen plans can use this alias.</span></span><input v-model="alias.restrict_plans" type="checkbox" role="switch" class="switch" :disabled="!data?.plans.length"></label>
      <p v-if="!data?.plans.length" class="subtle-text">No subscription plans exist yet.</p>
      <UiField v-if="alias.restrict_plans" label="Plans" optional v-slot="{ id }"><EntityPicker v-model="alias.plan_ids" multiple :search="searchPlans" :resolved="planOptions" :input-id="id" placeholder="Search plans" /></UiField>
      <label class="switch-row" style="padding:0"><span class="switch-row-copy"><strong>Enabled</strong><span>Disabled aliases refuse new requests.</span></span><input v-model="alias.enabled" type="checkbox" role="switch" class="switch"></label>
    </section>
    <UiField label="Audit reason" required :error="errors.reason" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="alias.reason" data-suggest="Point the alias to the preferred model" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
    <template #footer><button type="button" class="btn btn-secondary" :disabled="busy" @click="aliasOpen = false">Cancel</button><button type="button" class="btn btn-primary" :disabled="busy" @click="saveAlias"><span v-if="busy" class="spinner" aria-hidden="true" />Save alias</button></template>
  </UiDrawer>

  <UiDrawer :open="limitOpen" title="Shared limits" description="Applied per upstream model in this project and shared by all its aliases." :busy="busy" @close="limitOpen = false">
    <UiField label="Upstream model" required :error="errors.model" v-slot="{ id, describedby, invalid }">
      <EntityPicker v-model="limitForm.provider_model" :search="searchUpstream" :input-id="id" :describedby="describedby" :invalid="invalid" :resolved="limitForm.provider_model ? [{ id: limitForm.provider_model, label: limitForm.provider_model }] : []" placeholder="Search verified models" />
    </UiField>
    <div class="form-grid">
      <UiField v-for="[key, label, hint] in [['rate_rpm', 'Requests per minute', 'From your provider quota'], ['rate_tpm', 'Tokens per minute', 'Input + output'], ['rate_rpd', 'Requests per day', 'Resets at 00:00 UTC'], ['concurrency', 'Parallel requests', '1–1000']] as const" :key="key" :label="label" :hint="hint" required :error="errors[key]" v-slot="{ id, describedby, invalid }">
        <input :id="id" v-model.number="limitForm[key]" class="input" type="number" min="1" :aria-describedby="describedby" :aria-invalid="invalid">
      </UiField>
      <UiField label="Daily token cap" hint="Leave empty for no cap." optional v-slot="{ id }"><input :id="id" v-model.number="limitForm.daily_token_cap" class="input" type="number" min="1"></UiField>
      <UiField :label="costCurrency ? `Daily cost cap (${costCurrency})` : 'Daily cost cap (unit not confirmed)'" :hint="costCurrency ? 'Estimated provider cost per day across all aliases of this model, for example 50. Empty = no cap.' : 'Set the provider cost currency on the Usage tab first.'" optional v-slot="{ id, describedby }"><input :id="id" v-model="limitForm.cost_cap_amount" class="input" type="number" min="0" :step="costCurrency ? '0.01' : '1'" :disabled="!costCurrency" :aria-describedby="describedby"></UiField>
    </div>
    <UiField label="Audit reason" required :error="errors.reason" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="limitForm.reason" data-suggest="Model usage limit adjusted" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
    <template #footer><button type="button" class="btn btn-secondary" :disabled="busy" @click="limitOpen = false">Cancel</button><button type="button" class="btn btn-primary" :disabled="busy" @click="saveLimit"><span v-if="busy" class="spinner" aria-hidden="true" />Save limits</button></template>
  </UiDrawer>
</template>
