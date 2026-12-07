<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue';
import { CalendarDays, ChevronLeft, ChevronRight } from '@lucide/vue';

// Themed date picker (YYYY-MM-DD). Keyboard: arrows move by day/week, PageUp/PageDown by month,
// Home/End to week start/end, Enter selects, Escape closes. A hidden native input keeps form validation.
const model = defineModel<string>({ default: '' });
const props = withDefaults(defineProps<{ min?: string; max?: string; required?: boolean; placeholder?: string; label?: string; id?: string; invalid?: boolean }>(),
  { placeholder: 'Select a date' });
const id = useId();
const panel = ref<HTMLElement | null>(null);
const trigger = ref<HTMLButtonElement | null>(null);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = (value?: string) => (value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T00:00:00') : null);
const today = iso(new Date());
const focus = ref<Date>(parse(model.value) ?? new Date());
const monthLabel = computed(() => new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' }).format(focus.value));
const display = computed(() => {
  const d = parse(model.value);
  return d ? new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(d) : '';
});
const weekdays = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const days = computed(() => {
  const first = new Date(focus.value.getFullYear(), focus.value.getMonth(), 1);
  const start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
});
const disabled = (d: Date) => (props.min && iso(d) < props.min) || (props.max && iso(d) > props.max);

function place() {
  const rect = trigger.value?.getBoundingClientRect();
  if (!rect || !panel.value) return;
  const width = 296;
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
  const below = rect.bottom + 6 + 340 < window.innerHeight;
  panel.value.style.left = left + 'px';
  panel.value.style.top = below ? rect.bottom + 6 + 'px' : Math.max(8, rect.top - 346) + 'px';
}
// Disabled days can't take focus: keep the focused day inside min/max, otherwise opening the calendar (today before
// the minimum) or arrowing onto a disabled day left keyboard focus on the trigger.
function clamp(d: Date) {
  if (props.min && iso(d) < props.min) return parse(props.min) ?? d;
  if (props.max && iso(d) > props.max) return parse(props.max) ?? d;
  return d;
}
async function focusDay() {
  await nextTick();
  panel.value?.querySelector<HTMLButtonElement>(`[data-date="${iso(focus.value)}"]`)?.focus();
}
function onToggle(event: Event) {
  if ((event as ToggleEvent).newState === 'open') { focus.value = clamp(parse(model.value) ?? new Date()); place(); void focusDay(); }
}
function choose(d: Date) {
  if (disabled(d)) return;
  model.value = iso(d);
  panel.value?.hidePopover();
  trigger.value?.focus();
}
function shift(daysBy: number, months = 0) {
  const d = new Date(focus.value);
  if (months) d.setMonth(d.getMonth() + months); else d.setDate(d.getDate() + daysBy);
  focus.value = clamp(d);
  void focusDay();
}
function onKey(event: KeyboardEvent) {
  const map: Record<string, () => void> = {
    ArrowLeft: () => shift(-1), ArrowRight: () => shift(1), ArrowUp: () => shift(-7), ArrowDown: () => shift(7),
    PageUp: () => shift(0, -1), PageDown: () => shift(0, 1),
    Home: () => shift(-((focus.value.getDay() + 6) % 7)), End: () => shift(6 - ((focus.value.getDay() + 6) % 7)),
  };
  if (map[event.key]) { event.preventDefault(); map[event.key](); }
}
</script>

<template>
  <span class="ui-date">
    <button :id="props.id" ref="trigger" type="button" class="ui-date-trigger" :aria-invalid="props.invalid || undefined" :data-empty="!model" :popovertarget="id + '-cal'"
      :aria-label="(label ? label + ', ' : '') + (display || placeholder)" aria-haspopup="dialog">
      <span>{{ display || placeholder }}</span>
      <CalendarDays :size="16" aria-hidden="true" />
    </button>
    <input class="visually-hidden" tabindex="-1" aria-hidden="true" :value="model" :required="required"
      @invalid="trigger?.focus()" @focus="trigger?.focus()" />
    <div :id="id + '-cal'" ref="panel" popover="auto" class="ui-calendar" role="dialog" :aria-label="'Choose ' + (label || 'date')" @toggle="onToggle">
      <div class="ui-calendar-head">
        <button type="button" class="btn btn-icon btn-sm" aria-label="Previous month" @click="shift(0, -1)"><ChevronLeft :size="16" aria-hidden="true" /></button>
        <strong aria-live="polite">{{ monthLabel }}</strong>
        <button type="button" class="btn btn-icon btn-sm" aria-label="Next month" @click="shift(0, 1)"><ChevronRight :size="16" aria-hidden="true" /></button>
      </div>
      <div class="ui-calendar-grid" role="grid" :aria-label="monthLabel" @keydown="onKey">
        <span v-for="w in weekdays" :key="w" role="columnheader">{{ w }}</span>
        <button v-for="d in days" :key="iso(d)" type="button" class="ui-calendar-day" role="gridcell" :data-date="iso(d)"
          :data-outside="d.getMonth() !== focus.getMonth()" :data-today="iso(d) === today" :aria-selected="iso(d) === model"
          :tabindex="iso(d) === iso(focus) ? 0 : -1" :disabled="!!disabled(d)"
          :aria-label="new Intl.DateTimeFormat('en', { dateStyle: 'full' }).format(d)" @click="choose(d)">{{ d.getDate() }}</button>
      </div>
      <div class="ui-calendar-foot">
        <button type="button" class="btn btn-ghost btn-sm" @click="choose(new Date())">Today</button>
        <button v-if="!required && model" type="button" class="btn btn-ghost btn-sm" @click="model = ''; panel?.hidePopover()">Clear</button>
      </div>
    </div>
  </span>
</template>
