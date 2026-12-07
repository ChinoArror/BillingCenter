<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { Info, RefreshCw } from '@lucide/vue';
import { adminGet } from '../../lib/admin-api';
import { relative } from '../../lib/format';
import { useResource } from '../../lib/resource';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';

type Health = { release_mode: string; environment: string; bindings: Record<string, boolean>; flags: Record<string, boolean>; stripe: { mode: string | null; configured: boolean } };
const health = useResource<Health>(() => '/v1/admin/health');
const ai = ref<{ provider_configured: boolean; last_check: { checked_at: number; status: string; detail: string | null } | null; recent_24h?: { succeeded: number; failed: number; unknown: number } | null } | null>(null);
const bindingLabels: Record<string, string> = { database: 'Database (D1)', user_quota: 'Usage counters (Durable Object)', provider_rate: 'AI rate limiter (Durable Object)', auth_service: 'AuthCenter service binding', assets: 'Catalog media storage (R2)', email: 'Direct email binding (Billing email goes through AuthCenter)' };
const flagLabels: Record<string, string> = { stripe_checkout_enabled: 'Stripe Checkout', stripe_admin_refunds_enabled: 'Administrator refunds', stripe_portal_enabled: 'Customer billing portal', signup_gifts_enabled: 'Registration gift redemption', private_storage_enabled: 'Private storage pilot', ai_gateway_enabled: 'AI gateway' };
async function load() { await health.load(); const r = await adminGet<NonNullable<typeof ai.value>>('/v1/admin/ai/models'); ai.value = r.ok ? r.data : null; }
onMounted(load);
</script>

<template>
  <PageHeader title="System health" description="What this deployment is configured with, which features are on, and when external providers were last verified.">
    <span v-if="health.fetchedAt.value" class="freshness">Loaded {{ relative(health.fetchedAt.value) }}</span>
    <button type="button" class="btn btn-secondary btn-sm" @click="load"><RefreshCw :size="14" aria-hidden="true" />Reload</button>
  </PageHeader>
  <div class="callout" data-tone="neutral"><Info :size="18" aria-hidden="true" /><div class="callout-body"><span><strong>Configured</strong> means a binding or setting exists; it doesn’t prove the service works. Provider rows show when something was last verified.</span></div></div>
  <StateView :state="health.state.value" :error="health.error.value" :has-data="!!health.data.value" label="health" @retry="load">
    <div v-if="health.data.value" class="grid-2">
      <section class="panel"><div class="panel-head"><h2>Runtime</h2></div><div class="panel-body">
        <div class="kv-row"><span>Environment</span><span>{{ health.data.value.environment }}</span></div>
        <div class="kv-row"><span>Release mode</span><span>{{ health.data.value.release_mode }}</span></div>
        <div v-for="(value, key) in health.data.value.bindings" :key="key" class="kv-row"><span>{{ bindingLabels[key] ?? key }}</span><StatusBadge :status="value ? 'enabled' : 'disabled'" :label="value ? 'Configured' : 'Not configured'" /></div>
      </div></section>
      <section class="panel"><div class="panel-head"><h2>Features</h2></div><div class="panel-body">
        <div v-for="(value, key) in health.data.value.flags" :key="key" class="kv-row"><span>{{ flagLabels[key] ?? key }}</span><StatusBadge :status="value ? 'enabled' : 'disabled'" /></div>
      </div></section>
      <section class="panel"><div class="panel-head"><h2>Providers</h2></div><div class="panel-body">
        <div class="kv-row"><span>Stripe</span><span>{{ health.data.value.stripe.configured ? 'Configured · ' + health.data.value.stripe.mode + ' mode · not continuously checked' : 'Not configured' }}</span></div>
        <div class="kv-row"><span>Gemini</span><span v-if="!ai">Unknown</span><span v-else-if="!ai.provider_configured">Not configured</span><span v-else-if="!ai.last_check">Configured · never checked</span>
          <span v-else><StatusBadge :status="ai.last_check.status" :label="ai.last_check.status === 'pass' ? 'Last check passed' : 'Last check failed'" /> {{ relative(ai.last_check.checked_at) }}<template v-if="ai.last_check.status !== 'pass'"> · {{ ai.last_check.detail }}</template>
            <template v-if="ai.recent_24h && (ai.recent_24h.succeeded + ai.recent_24h.failed)"> · last 24 h: {{ ai.recent_24h.succeeded }} succeeded, {{ ai.recent_24h.failed }} failed</template><template v-else> · no requests in the last 24 h</template></span></div>
        <p class="subtle-text" style="margin-top:8px"><a href="/dash/models">Check Gemini now</a>. Stripe connectivity is shown by successful checkouts and webhooks (see <a href="/dash/reconciliation">Reconciliation</a>).</p>
      </div></section>
    </div>
  </StateView>
</template>
