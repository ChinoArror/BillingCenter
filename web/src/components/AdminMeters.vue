<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { adminGet, adminSend, describeError, formatEpoch } from '../lib/admin-api';

type Meter = { app_id: string; meter_code: string; version: number; display_name: string; unit: string; meter_kind: string;
  included_quantity: number; reservation_ttl_seconds: number; state: string; updated_at: number };

const meters = ref<Meter[] | null>(null);
const error = ref('');
const message = ref('');
const busy = ref(false);
const blank = () => ({ app_id: '', meter_code: '', display_name: '', unit: 'unit', meter_kind: 'consumable', included_quantity: 0,
  reservation_ttl_seconds: 900, state: 'active', reason: '', expected_version: undefined as number | undefined });
const form = ref(blank());

async function load() {
  const result = await adminGet<{ items: Meter[] }>('/v1/admin/meters');
  if (result.ok) meters.value = result.data.items; else error.value = describeError(result.code);
}

function edit(meter: Meter) {
  form.value = { ...meter, reason: '', expected_version: meter.version };
  message.value = '';
}

async function save() {
  busy.value = true;
  const result = await adminSend('/v1/admin/meters', 'PUT', form.value);
  busy.value = false;
  if (!result.ok) { message.value = describeError(result.code); return; }
  message.value = 'Meter saved.';
  form.value = blank();
  await load();
}
onMounted(load);
</script>

<template>
  <section class="section-stack">
    <article class="ui-card section-stack" aria-labelledby="meter-list">
      <h2 id="meter-list">Resource meters</h2>
      <p class="muted">Meters let Apps reserve, commit and release business resources such as exports or jobs. Each change creates a new version.</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!meters" role="status">Loading meters…</p>
      <div v-else-if="meters.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>App</th><th>Meter</th><th>Kind</th><th>Included</th><th>Status</th><th>Version</th><th>Updated</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody><tr v-for="meter in meters" :key="meter.app_id + meter.meter_code">
            <td>{{ meter.app_id }}</td><td>{{ meter.display_name }} <small class="muted">({{ meter.meter_code }}, {{ meter.unit }})</small></td>
            <td>{{ meter.meter_kind }}</td><td>{{ meter.included_quantity }}</td>
            <td><span class="status-pill" :class="meter.state === 'active' ? 'status-pill--success' : 'status-pill--warning'">{{ meter.state }}</span></td>
            <td>v{{ meter.version }}</td><td>{{ formatEpoch(meter.updated_at) }}</td>
            <td><button class="ui-button-ghost" type="button" @click="edit(meter)">Edit</button></td>
          </tr></tbody></table>
      </div>
      <p v-else class="muted">No meters defined yet.</p>
    </article>

    <form class="ui-card section-stack" aria-labelledby="meter-form" @submit.prevent="save">
      <h2 id="meter-form">{{ form.expected_version ? 'Edit meter' : 'Define a meter' }}</h2>
      <div class="admin-grid">
        <label>App ID <input v-model="form.app_id" class="ui-input" required maxlength="96" :readonly="Boolean(form.expected_version)"></label>
        <label>Meter code <input v-model="form.meter_code" class="ui-input" required pattern="[a-z][a-z0-9_-]{0,63}" :readonly="Boolean(form.expected_version)"></label>
        <label>Display name <input v-model="form.display_name" class="ui-input" required maxlength="80"></label>
        <label>Unit <input v-model="form.unit" class="ui-input" required maxlength="32"></label>
        <label>Kind <select v-model="form.meter_kind" class="ui-input" :disabled="Boolean(form.expected_version)"><option value="consumable">Consumable balance</option><option value="capacity">Capacity occupancy</option></select></label>
        <label>Included per user <input v-model.number="form.included_quantity" class="ui-input" type="number" min="0"></label>
        <label>Reservation lifetime (seconds) <input v-model.number="form.reservation_ttl_seconds" class="ui-input" type="number" min="60" max="86400"></label>
        <label>Status <select v-model="form.state" class="ui-input"><option value="active">Active</option><option value="paused">Paused</option><option value="retired">Retired</option></select></label>
      </div>
      <label>Audit reason <input v-model="form.reason" class="ui-input" required minlength="3" maxlength="300"></label>
      <div class="inline-form">
        <button class="ui-button-primary" type="submit" :disabled="busy">Save meter</button>
        <button v-if="form.expected_version" class="ui-button-ghost" type="button" @click="form = blank()">Cancel</button>
      </div>
      <p v-if="message" role="status">{{ message }}</p>
    </form>
  </section>
</template>
