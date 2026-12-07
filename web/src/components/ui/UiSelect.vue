<script setup lang="ts" generic="T extends string | number | null">
import { computed, nextTick, onUnmounted, ref, useId } from 'vue';
import { Check, ChevronDown } from '@lucide/vue';
import { anchor } from '../../lib/position';

// Accessible custom select (button + listbox in the top layer). Keyboard: Enter/Space/ArrowDown open,
// arrows/Home/End move, Enter selects, Escape closes, typing jumps to the first matching option.
export type SelectOption<V> = { value: V; label: string; hint?: string; disabled?: boolean };
const props = withDefaults(defineProps<{ options: SelectOption<T>[]; placeholder?: string; disabled?: boolean; invalid?: boolean; label?: string; describedby?: string; id?: string }>(),
  { placeholder: 'Choose…' });
const model = defineModel<T>();
const uid = useId();
const triggerId = computed(() => props.id ?? uid + '-trigger');
const open = ref(false);
const active = ref(-1);
const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const selected = computed(() => props.options.find(option => option.value === model.value) ?? null);
let release: (() => void) | null = null;
let typed = ''; let typedTimer = 0;

async function show() {
  if (props.disabled || open.value) return;
  open.value = true;
  await nextTick();
  panel.value?.showPopover?.();
  release = anchor(panel.value!, trigger.value!, { matchWidth: true });
  active.value = Math.max(0, props.options.findIndex(option => option.value === model.value));
  scrollActive();
}
function hide(focus = true) {
  if (!open.value) return;
  open.value = false;
  release?.(); release = null;
  try { panel.value?.hidePopover?.(); } catch { /* already hidden */ }
  if (focus) trigger.value?.focus();
}
function choose(index: number) {
  const option = props.options[index];
  if (!option || option.disabled) return;
  model.value = option.value;
  hide();
}
function move(delta: number) {
  if (!props.options.length) return;
  let next = active.value;
  for (let i = 0; i < props.options.length; i++) {
    next = (next + delta + props.options.length) % props.options.length;
    if (!props.options[next].disabled) break;
  }
  active.value = next;
  scrollActive();
}
function scrollActive() { void nextTick(() => panel.value?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })); }
function onKey(event: KeyboardEvent) {
  if (!open.value) {
    if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); void show(); }
    return;
  }
  if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
  else if (event.key === 'Home') { event.preventDefault(); active.value = -1; move(1); }
  else if (event.key === 'End') { event.preventDefault(); active.value = props.options.length; move(-1); }
  else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(active.value); }
  else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); hide(); }
  else if (event.key === 'Tab') hide(false);
  else if (event.key.length === 1) {
    typed += event.key.toLowerCase(); window.clearTimeout(typedTimer); typedTimer = window.setTimeout(() => { typed = ''; }, 600);
    const index = props.options.findIndex(option => !option.disabled && option.label.toLowerCase().startsWith(typed));
    if (index >= 0) { active.value = index; scrollActive(); }
  }
}
function onToggle(event: Event) { if ((event as ToggleEvent).newState === 'closed' && open.value) hide(false); }
onUnmounted(() => release?.());
</script>

<template>
  <div class="ui-select">
    <button :id="triggerId" ref="trigger" type="button" class="listbox-trigger" role="combobox" :aria-expanded="open" :aria-controls="uid + '-list'"
      aria-haspopup="listbox" :aria-activedescendant="open && active >= 0 ? uid + '-opt-' + active : undefined" :aria-invalid="invalid || undefined"
      :aria-describedby="describedby" :aria-label="label ? label + ', ' + (selected?.label ?? placeholder) : undefined"
      :data-placeholder="!selected" :disabled="disabled" @click="open ? hide() : show()" @keydown="onKey">
      <span class="listbox-value truncate">{{ selected?.label ?? placeholder }}</span>
      <ChevronDown :size="16" aria-hidden="true" />
    </button>
    <div :id="uid + '-list'" ref="panel" popover="auto" class="popover listbox-panel" role="listbox" :aria-label="label" tabindex="-1" @toggle="onToggle">
      <div v-for="(option, index) in options" :id="uid + '-opt-' + index" :key="String(option.value)" class="option" role="option"
        :aria-selected="option.value === model" :aria-disabled="option.disabled || undefined" :data-active="index === active"
        @mousedown.prevent @mousemove="active = index" @click="choose(index)">
        <span class="option-copy"><span>{{ option.label }}</span><small v-if="option.hint">{{ option.hint }}</small></span>
        <Check v-if="option.value === model" class="option-check" :size="16" aria-hidden="true" />
      </div>
      <p v-if="!options.length" class="listbox-status">No options available.</p>
    </div>
  </div>
</template>
