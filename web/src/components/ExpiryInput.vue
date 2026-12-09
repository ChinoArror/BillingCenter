<script setup lang="ts">
// Expiry for a gift part: none, a fixed date, or a number of days after the gift is given (for saved gifts that are
// given again later, a relative expiry keeps every recipient's validity the same).
import { computed } from 'vue';
import { todayInput } from '../lib/format';
import UiSelect from './ui/UiSelect.vue';
import UiDatePicker from './ui/UiDatePicker.vue';

export type Expiry = { mode: 'none' | 'date' | 'days'; date: string; days: number | null };
const model = defineModel<Expiry>({ required: true });
const props = withDefaults(defineProps<{ label: string; noneLabel?: string; invalid?: boolean }>(), { noneLabel: 'No expiry' });
const options = computed(() => [{ value: 'none', label: props.noneLabel }, { value: 'date', label: 'On a date' }, { value: 'days', label: 'Days after it’s given' }]);
</script>

<template>
  <div class="row expiry-input" style="flex-wrap:nowrap;gap:8px">
    <UiSelect :model-value="model.mode" :options="options" :label="label + ' type'" style="min-width:12rem" @update:model-value="value => model = { ...model, mode: value as Expiry['mode'] }" />
    <UiDatePicker v-if="model.mode === 'date'" :model-value="model.date" :label="label" :min="todayInput(1)" @update:model-value="value => model = { ...model, date: value }" />
    <span v-else-if="model.mode === 'days'" class="input-affix" style="max-width:10rem">
      <input :value="model.days ?? ''" class="input" type="number" min="1" max="3650" step="1" inputmode="numeric" :aria-label="label + ' in days'" :aria-invalid="invalid"
        @input="event => model = { ...model, days: (event.target as HTMLInputElement).value === '' ? null : Number((event.target as HTMLInputElement).value) }">
      <span class="affix">days</span>
    </span>
  </div>
</template>
