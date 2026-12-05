<script setup lang="ts">
import { ref } from 'vue';
import { ClipboardCheck } from '@lucide/vue';
import { fetchResource } from '../lib/billing-api';
import type { ResourceState } from '../lib/api-types';
import StateCard from './StateCard.vue';

defineProps<{ loginUrl: string }>();
const endpoint = '/v1/admin/storage/integration-check';
const appId = ref(new URLSearchParams(location.search).get('app_id') || '');
type Registration = {
  status: string;
  registry_version: number;
  storage_enabled: number;
  storage_policy_id: string | null;
  storage_protocol_version: number | null;
  policy_version: number | null;
};
type Report = { app_id: string; checked_at: number; registration: Registration | null };
const state = ref<ResourceState<Report>>();

function parseReport(value: unknown): Report | null {
  if (!value || typeof value !== 'object') return null;
  const report = value as Report;
  if (typeof report.app_id !== 'string' || !Number.isSafeInteger(report.checked_at)) return null;
  return report.registration === null || (report.registration && typeof report.registration.status === 'string'
    && Number.isSafeInteger(report.registration.registry_version)) ? report : null;
}

async function check() {
  const id = appId.value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(id) || state.value?.kind === 'loading') return;
  state.value = { kind: 'loading' };
  state.value = await fetchResource(endpoint + '?' + new URLSearchParams({ app_id: id }), parseReport);
}
</script>

<template>
  <div class="section-stack ui-card-subtle">
    <form class="check-form" @submit.prevent="check">
      <label>App ID
        <input v-model="appId" required maxlength="100" pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{0,99}" autocomplete="off">
      </label>
      <button class="ui-button-primary" type="submit" :disabled="state?.kind === 'loading'">
        <ClipboardCheck :size="16" aria-hidden="true" /> Check configuration
      </button>
    </form>
    <div v-if="state?.kind === 'ready'" role="status" class="check-result">
      <p><strong>{{ state.data.app_id }}</strong> · {{ new Date(state.data.checked_at * 1000).toLocaleString('en') }}</p>
      <template v-if="state.data.registration">
        <p>Registry version {{ state.data.registration.registry_version }} · {{ state.data.registration.status }}</p>
        <p v-if="state.data.registration.storage_enabled !== 1">Storage metering is disabled for this app.</p>
        <template v-else>
          <p>Protocol {{ state.data.registration.storage_protocol_version ?? 'unverified' }}</p>
          <p v-if="state.data.registration.policy_version">Policy {{ state.data.registration.storage_policy_id }} · version {{ state.data.registration.policy_version }}</p>
          <p v-else>No Billing policy version is available. Check the policy ID and registry sync in AuthCenter.</p>
        </template>
      </template>
      <p v-else>This app is missing from the Billing registry. Check its registration and sync in AuthCenter.</p>
    </div>
    <StateCard v-else-if="state" :state="state" :endpoint="endpoint" :login-url="loginUrl" @retry="check" />
  </div>
</template>

<style scoped>
.check-form {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 0.75rem;
}

.check-form label {
  display: grid;
  gap: 0.375rem;
  flex: 1 1 12rem;
  font-weight: 600;
}

.check-form input {
  min-width: 0;
  min-height: 44px;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--input-bg);
  color: var(--text-primary);
}

.check-result {
  border-top: 1px solid var(--divider);
  padding-top: 0.75rem;
}

.check-result p {
  margin: 0.375rem 0;
  overflow-wrap: anywhere;
}
</style>
