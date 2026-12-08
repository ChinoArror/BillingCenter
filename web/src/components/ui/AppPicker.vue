<script setup lang="ts">
import { computed } from 'vue';
import EntityPicker, { type EntityOption } from './EntityPicker.vue';
import { accessModelLabel } from '../../lib/format';

// App picker over the synchronized Billing registry. `eligible` decides which Apps can be chosen; ineligible Apps stay
// visible with the reason so administrators understand why.
export type RegistryApp = { app_id: string; display_name?: string | null; access_model: string; status: string; storage_enabled?: number | null };
const props = withDefaults(defineProps<{ apps: RegistryApp[]; // eslint-disable-next-line @typescript-eslint/no-explicit-any
  eligible?: (app: any) => string | true; multiple?: boolean; invalid?: boolean; describedby?: string; inputId?: string; placeholder?: string; disabled?: boolean; label?: string }>(),
  { placeholder: 'Search Apps by name or ID' });
const model = defineModel<string | string[] | null>({ default: null });
const emit = defineEmits<{ pick: [option: EntityOption | null] }>();
const options = computed<EntityOption[]>(() => props.apps.map(app => {
  const verdict = props.eligible ? props.eligible(app) : true;
  return { id: app.app_id, label: app.display_name || app.app_id, sub: `${app.app_id} · ${accessModelLabel[app.access_model] ?? app.access_model}${app.status !== 'active' ? ' · ' + app.status : ''}${(app as { pending_storage_policy_id?: string | null }).pending_storage_policy_id ? ' · waiting for storage policy ' + (app as { pending_storage_policy_id?: string | null }).pending_storage_policy_id : ''}`,
    disabled: verdict !== true, disabledReason: verdict === true ? undefined : verdict };
}));
async function search(query: string) {
  const q = query.toLowerCase();
  return options.value.filter(option => !q || option.label.toLowerCase().includes(q) || option.id.toLowerCase().includes(q))
    .sort((a, b) => Number(Boolean(a.disabled)) - Number(Boolean(b.disabled)));
}
</script>

<template>
  <EntityPicker v-model="model" :search="search" :resolved="options" :multiple="multiple" :invalid="invalid" :describedby="describedby" :input-id="inputId"
    :placeholder="placeholder" :disabled="disabled" :label="label" empty-text="No Apps match." @pick="emit('pick', $event)" />
</template>
