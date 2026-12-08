<script setup lang="ts">
import EntityPicker, { type EntityOption } from './EntityPicker.vue';
import { describeError } from '../../lib/admin-api';
import { people, personOption, type Person } from '../../lib/people';

// People picker backed by the authorized AuthCenter directory (server-side search, at most 20 results).
// Search by name, email, username or paste an exact user ID. The canonical user ID is submitted.
// `unavailable` lists people who can't be chosen here (ID → reason shown on the option), for example the Owner.
const props = withDefaults(defineProps<{ placeholder?: string; invalid?: boolean; describedby?: string; inputId?: string; multiple?: boolean; resolved?: EntityOption[]; disabled?: boolean; label?: string; unavailable?: Record<string, string> }>(),
  { placeholder: 'Search by name, email or user ID' });
const model = defineModel<string | string[] | null>({ default: null });
const emit = defineEmits<{ pick: [option: EntityOption | null] }>();
async function search(query: string, signal: AbortSignal) {
  const response = await fetch('/v1/admin/directory?q=' + encodeURIComponent(query), { credentials: 'same-origin', signal });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(describeError(body?.code ?? 'directory_unavailable'));
  // Remember the people found, so names (not IDs) appear in toasts, lists and confirmations after picking.
  for (const person of body.items as Person[]) people.set(person.uuid, person);
  return (body.items as Person[]).map(personOption).map(option => props.unavailable?.[option.id] ? { ...option, disabled: true, disabledReason: props.unavailable[option.id] } : option);
}
</script>

<template>
  <EntityPicker v-model="model" :search="search" :min-chars="2" :placeholder="placeholder" :invalid="invalid" :describedby="describedby" :input-id="inputId"
    :multiple="multiple" :resolved="resolved" :disabled="disabled" :label="label" empty-text="No people match. Try an email address or the full user ID." @pick="emit('pick', $event)" />
</template>
