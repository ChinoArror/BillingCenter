<script setup lang="ts">
import UiDatePicker from './ui/UiDatePicker.vue';
import { computed, onMounted, ref } from 'vue';
import { adminGet, adminSend, commandKey, dateInputToEpoch, describeError, formatEpoch, resetKindLabels } from '../lib/admin-api';

type Gift = { gift_id: string; target_uuid: string; operator: string; reason: string; state: string; created_at: number; kinds: string[] };
type Component = Record<string, unknown> & { kind: string };

const props = defineProps<{ canWrite: boolean }>();
const gifts = ref<Gift[] | null>(null);
const listError = ref('');
const lifetimeApps = ref<string[]>([]);
const meters = ref<Array<{ app_id: string; meter_code: string; display_name: string; state: string }>>([]);
const user = ref(new URLSearchParams(location.search).get('user') ?? '');
const selectedApps = ref<string[]>([]);
const credits = ref<number | null>(null);
const creditsExpiry = ref('');
const storageMiB = ref<number | null>(null);
const storageExpiry = ref('');
const cardKind = ref('');
const cardCount = ref(1);
const cardExpiry = ref('');
const immediateReset = ref('');
const meterKey = ref('');
const meterQuantity = ref<number | null>(null);
const reason = ref('');
const preview = ref<Component[] | null>(null);
const pendingKey = ref('');
const message = ref('');
const busy = ref(false);

const components = computed<Component[]>(() => {
  const list: Component[] = [];
  if (selectedApps.value.length) list.push({ kind: 'lifetime_apps', app_ids: [...selectedApps.value] });
  if (credits.value && credits.value > 0) list.push({ kind: 'credits', units: credits.value, expires_at: dateInputToEpoch(creditsExpiry.value) });
  if (storageMiB.value && storageMiB.value > 0) list.push({ kind: 'storage', bytes: Math.round(storageMiB.value * 1048576), expires_at: dateInputToEpoch(storageExpiry.value) });
  if (cardKind.value) list.push({ kind: 'reset_cards', reset_kind: cardKind.value, count: cardCount.value, expires_at: dateInputToEpoch(cardExpiry.value) });
  if (immediateReset.value) list.push({ kind: 'immediate_reset', reset_kind: immediateReset.value });
  if (meterKey.value && meterQuantity.value && meterQuantity.value > 0) {
    const [app_id, meter_code] = meterKey.value.split('/');
    list.push({ kind: 'meter', app_id, meter_code, quantity: meterQuantity.value });
  }
  return list;
});

function describe(component: Component) {
  switch (component.kind) {
    case 'lifetime_apps': return `Lifetime access: ${(component.app_ids as string[]).join(', ')}`;
    case 'credits': return `${component.units} Extra AI Credits${component.expires_at ? ' until ' + formatEpoch(component.expires_at as number) : ''}`;
    case 'storage': return `${Math.round((component.bytes as number) / 1048576)} MiB storage${component.expires_at ? ' until ' + formatEpoch(component.expires_at as number) : ''}`;
    case 'reset_cards': return `${component.count} × ${resetKindLabels[component.reset_kind as string]} card`;
    case 'immediate_reset': return `Immediate ${resetKindLabels[component.reset_kind as string]}`;
    case 'meter': return `${component.quantity} × ${component.app_id}/${component.meter_code}`;
    default: return component.kind;
  }
}

async function load() {
  const [list, apps, meterList] = await Promise.all([
    adminGet<{ items: Gift[] }>('/v1/admin/gifts'),
    props.canWrite ? adminGet<{ items: Array<{ app_id: string }> }>('/v1/admin/lifetime-apps') : Promise.resolve(null),
    props.canWrite ? adminGet<{ items: typeof meters.value }>('/v1/admin/meters') : Promise.resolve(null),
  ]);
  if (list.ok) gifts.value = list.data.items; else listError.value = describeError(list.code);
  if (apps?.ok) lifetimeApps.value = apps.data.items.map(item => item.app_id);
  if (meterList?.ok) meters.value = meterList.data.items.filter(item => item.state === 'active');
}

function toggleAll(all: boolean) { selectedApps.value = all ? [...lifetimeApps.value] : []; }

async function submit(confirmGift: boolean) {
  message.value = '';
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(user.value.trim())) { message.value = describeError('invalid_user'); return; }
  if (!components.value.length) { message.value = 'Add at least one gift component.'; return; }
  if (reason.value.trim().length < 3) { message.value = describeError('reason_required'); return; }
  busy.value = true;
  if (!confirmGift) pendingKey.value = commandKey('gift');
  const result = await adminSend<{ components: Component[]; state?: string }>('/v1/admin/gifts', 'POST', {
    user_uuid: user.value.trim(), reason: reason.value, command_key: pendingKey.value, components: components.value, preview: !confirmGift,
  });
  busy.value = false;
  if (!result.ok) { message.value = describeError(result.code); return; }
  if (!confirmGift) { preview.value = result.data.components; return; }
  message.value = result.data.state === 'fulfilled' ? 'Gift delivered.' : 'Gift recorded. Some components are pending and will be retried automatically.';
  preview.value = null;
  selectedApps.value = []; credits.value = null; storageMiB.value = null; cardKind.value = ''; immediateReset.value = ''; meterKey.value = ''; meterQuantity.value = null;
  reason.value = '';
  await load();
}

async function retry(id: string) {
  const result = await adminSend(`/v1/admin/gifts/${id}/retry`, 'POST', {});
  message.value = result.ok ? 'Retry finished.' : describeError(result.code);
  await load();
}

onMounted(load);
</script>

<template>
  <section class="section-stack">
    <form v-if="props.canWrite" class="ui-card section-stack" aria-labelledby="gift-heading" @submit.prevent="submit(Boolean(preview))">
      <h2 id="gift-heading">Send a gift</h2>
      <p class="muted">Gifts are delivered through the same fulfillment engine as purchases. Each component is applied once, even if you retry.</p>
      <label>Recipient user ID <input v-model="user" class="ui-input" required maxlength="100" autocomplete="off" spellcheck="false" @input="preview = null"></label>
      <fieldset class="section-stack" @change="preview = null">
        <legend>Lifetime Apps</legend>
        <div v-if="lifetimeApps.length" class="inline-form">
          <button class="ui-button-ghost" type="button" @click="toggleAll(true)">Select all</button>
          <button class="ui-button-ghost" type="button" @click="toggleAll(false)">Clear</button>
        </div>
        <div v-if="lifetimeApps.length" class="chip-grid">
          <label v-for="app in lifetimeApps" :key="app" class="chip"><input v-model="selectedApps" type="checkbox" :value="app"> {{ app }}</label>
        </div>
        <p v-else class="muted">No active lifetime Apps are registered.</p>
      </fieldset>
      <div class="admin-grid" @change="preview = null">
        <fieldset class="section-stack"><legend>Extra AI Credits</legend>
          <label>Amount <input v-model.number="credits" class="ui-input" type="number" min="1"></label>
          <label><span>Expires (optional)</span> <UiDatePicker v-model="creditsExpiry" label="Expires (optional)" :min="new Date().toISOString().slice(0, 10)" /></label>
        </fieldset>
        <fieldset class="section-stack"><legend>Storage</legend>
          <label>MiB <input v-model.number="storageMiB" class="ui-input" type="number" min="1"></label>
          <label><span>Expires (optional)</span> <UiDatePicker v-model="storageExpiry" label="Expires (optional)" :min="new Date().toISOString().slice(0, 10)" /></label>
        </fieldset>
        <fieldset class="section-stack"><legend>Reset cards</legend>
          <label>Type <select v-model="cardKind" class="ui-input"><option value="">None</option><option v-for="(label, key) in resetKindLabels" :key="key" :value="key">{{ label }}</option></select></label>
          <label>Count <input v-model.number="cardCount" class="ui-input" type="number" min="1" max="50"></label>
          <label><span>Expires (optional)</span> <UiDatePicker v-model="cardExpiry" label="Expires (optional)" :min="new Date().toISOString().slice(0, 10)" /></label>
        </fieldset>
        <fieldset class="section-stack"><legend>Immediate reset and meters</legend>
          <label>Reset now <select v-model="immediateReset" class="ui-input"><option value="">None</option><option v-for="(label, key) in resetKindLabels" :key="key" :value="key">{{ label }}</option></select></label>
          <label>Meter <select v-model="meterKey" class="ui-input"><option value="">None</option><option v-for="item in meters" :key="item.app_id + item.meter_code" :value="item.app_id + '/' + item.meter_code">{{ item.app_id }} · {{ item.display_name }}</option></select></label>
          <label>Quantity <input v-model.number="meterQuantity" class="ui-input" type="number" min="1"></label>
        </fieldset>
      </div>
      <label>Audit reason <input v-model="reason" class="ui-input" required minlength="3" maxlength="300"></label>
      <div v-if="preview" class="ui-card-subtle section-stack" role="region" aria-label="Gift preview">
        <strong>Review before sending to {{ user }}</strong>
        <ul class="plain-list"><li v-for="(item, index) in preview" :key="index">{{ describe(item) }}</li></ul>
        <p class="muted">Lifetime Apps the user already owns are recorded as no-ops. Resets with no usage do nothing.</p>
      </div>
      <div class="inline-form">
        <button v-if="!preview" class="ui-button-primary" type="submit" :disabled="busy">Preview gift</button>
        <template v-else>
          <button class="ui-button-primary" type="submit" :disabled="busy">Confirm and send</button>
          <button class="ui-button-ghost" type="button" @click="preview = null">Edit</button>
        </template>
      </div>
      <p v-if="message" role="status">{{ message }}</p>
    </form>

    <article class="ui-card section-stack" aria-labelledby="gift-list-heading">
      <h2 id="gift-list-heading">Recent gifts</h2>
      <p v-if="listError" role="alert">{{ listError }}</p>
      <p v-else-if="!gifts" role="status">Loading gifts…</p>
      <div v-else-if="gifts.length" class="table-wrap" tabindex="0">
        <table class="data-table"><thead><tr><th>Date</th><th>Recipient</th><th>Contents</th><th>Reason</th><th>Status</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody><tr v-for="gift in gifts" :key="gift.gift_id">
            <td>{{ formatEpoch(gift.created_at) }}</td>
            <td><a :href="'/dash/users?user=' + encodeURIComponent(gift.target_uuid)">{{ gift.target_uuid }}</a></td>
            <td>{{ gift.kinds.map(kind => kind.replace('_', ' ')).join(', ') }}</td>
            <td>{{ gift.reason }}</td>
            <td><span class="status-pill" :class="gift.state === 'fulfilled' ? 'status-pill--success' : 'status-pill--warning'">{{ gift.state.replace('_', ' ') }}</span></td>
            <td><button v-if="props.canWrite && gift.state !== 'fulfilled'" class="ui-button-ghost" type="button" @click="retry(gift.gift_id)">Retry</button></td>
          </tr></tbody></table>
      </div>
      <p v-else class="muted">No gifts yet.</p>
    </article>
  </section>
</template>
