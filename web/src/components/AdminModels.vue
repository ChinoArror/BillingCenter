<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { adminGet, adminSend, describeError } from '../lib/admin-api';

type Model = { model_code: string; label: string; project_code: string; provider_model: string; max_input_bytes: number;
  max_output_tokens: number; reserve_units: number; enabled: number };
type Limit = { project_code: string; provider_model: string; rate_rpm: number; rate_tpm: number; rate_rpd: number };

const props = defineProps<{ isOwner: boolean }>();
const data = ref<{ items: Model[]; provider_limits: Limit[]; gateway_enabled: boolean } | null>(null);
const error = ref('');
const message = ref('');

async function load() {
  const result = await adminGet<typeof data.value>('/v1/admin/models');
  if (result.ok) data.value = result.data; else error.value = describeError(result.code);
}

async function toggle(model: Model) {
  const reason = prompt(`Audit reason for ${model.enabled ? 'disabling' : 'enabling'} ${model.label}`);
  if (!reason || reason.trim().length < 3) return;
  const result = await adminSend('/v1/admin/models', 'PUT', { model_code: model.model_code, enabled: !model.enabled, reason });
  message.value = result.ok ? 'Model updated.' : describeError(result.code);
  await load();
}
onMounted(load);
</script>

<template>
  <section class="section-stack">
    <article class="ui-card section-stack" aria-labelledby="models-heading">
      <h2 id="models-heading">Model registry</h2>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!data" role="status">Loading models…</p>
      <template v-else>
        <p class="muted">AI Gateway is <strong>{{ data.gateway_enabled ? 'enabled' : 'disabled' }}</strong> for this deployment. Models are only served when both the Gateway and the model are enabled.</p>
        <div v-if="data.items.length" class="table-wrap" tabindex="0">
          <table class="data-table"><thead><tr><th>Model</th><th>Provider model</th><th>Max input</th><th>Max output tokens</th><th>Admission units</th><th>Status</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
            <tbody><tr v-for="model in data.items" :key="model.model_code">
              <td>{{ model.label }} <small class="muted">({{ model.model_code }})</small></td><td>{{ model.provider_model }}</td>
              <td>{{ model.max_input_bytes.toLocaleString('en') }} bytes</td><td>{{ model.max_output_tokens.toLocaleString('en') }}</td><td>{{ model.reserve_units.toLocaleString('en') }}</td>
              <td><span class="status-pill" :class="model.enabled ? 'status-pill--success' : 'status-pill--primary'">{{ model.enabled ? 'Enabled' : 'Disabled' }}</span></td>
              <td><button v-if="props.isOwner" class="ui-button-ghost" type="button" @click="toggle(model)">{{ model.enabled ? 'Disable' : 'Enable' }}</button></td>
            </tr></tbody></table>
        </div>
        <p v-else class="muted">No models are registered. Models are added after provider credentials and rate limits are confirmed.</p>
        <p v-if="message" role="status">{{ message }}</p>
      </template>
    </article>
    <article v-if="data" class="ui-card section-stack" aria-labelledby="limits-heading">
      <h2 id="limits-heading">Provider rate limits</h2>
      <div v-if="data.provider_limits.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>Project</th><th>Provider model</th><th>Requests / minute</th><th>Tokens / minute</th><th>Requests / day</th></tr></thead>
          <tbody><tr v-for="limit in data.provider_limits" :key="limit.project_code + limit.provider_model">
            <td>{{ limit.project_code }}</td><td>{{ limit.provider_model }}</td><td>{{ limit.rate_rpm.toLocaleString('en') }}</td><td>{{ limit.rate_tpm.toLocaleString('en') }}</td><td>{{ limit.rate_rpd.toLocaleString('en') }}</td>
          </tr></tbody></table>
      </div>
      <p v-else class="muted">No provider pools are configured.</p>
    </article>
  </section>
</template>
