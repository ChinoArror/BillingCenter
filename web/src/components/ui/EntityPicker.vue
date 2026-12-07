<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, useId, watch } from 'vue';
import { Check, Search, X } from '@lucide/vue';
import { anchor } from '../../lib/position';

// Searchable picker for existing entities (people, Apps, orders, plans…). Shows human-readable names with
// distinguishing details and submits canonical IDs. Debounced; stale responses are ignored; loading, empty and
// error states are distinct. `multiple` shows selected chips with removal.
export type EntityOption = { id: string; label: string; sub?: string; meta?: string; disabled?: boolean; disabledReason?: string };
const props = withDefaults(defineProps<{
  search: (query: string, signal: AbortSignal) => Promise<EntityOption[]>;
  multiple?: boolean; placeholder?: string; minChars?: number; disabled?: boolean; invalid?: boolean; describedby?: string;
  emptyText?: string; inputId?: string; max?: number; resolved?: EntityOption[]; label?: string;
}>(), { placeholder: 'Search…', minChars: 0, emptyText: 'No matches.', max: 50 });
const model = defineModel<string | string[] | null>({ default: null });
const emit = defineEmits<{ pick: [option: EntityOption | null] }>();
const uid = useId();
const query = ref('');
const open = ref(false);
const loading = ref(false);
const failed = ref('');
const results = ref<EntityOption[]>([]);
const active = ref(-1);
const known = ref(new Map<string, EntityOption>());
const input = ref<HTMLInputElement | null>(null);
const box = ref<HTMLElement | null>(null);
const panel = ref<HTMLElement | null>(null);
let timer = 0; let controller: AbortController | null = null; let generation = 0; let release: (() => void) | null = null;

watch(() => props.resolved, list => { for (const item of list ?? []) known.value.set(item.id, item); }, { immediate: true });
const selectedIds = computed(() => props.multiple ? (Array.isArray(model.value) ? model.value : []) : (typeof model.value === 'string' && model.value ? [model.value] : []));
const selected = computed(() => selectedIds.value.map(id => known.value.get(id) ?? { id, label: id }));
const showInput = computed(() => props.multiple || !selected.value.length);

async function run() {
  const mine = ++generation;
  controller?.abort();
  if (query.value.trim().length < props.minChars) { results.value = []; loading.value = false; failed.value = ''; return; }
  controller = new AbortController();
  loading.value = true; failed.value = '';
  try {
    const list = await props.search(query.value.trim(), controller.signal);
    if (mine !== generation) return;
    results.value = list.slice(0, props.max);
    for (const item of list) known.value.set(item.id, item);
    active.value = results.value.findIndex(item => !item.disabled);
  } catch (cause) {
    if (mine !== generation || (cause instanceof DOMException && cause.name === 'AbortError')) return;
    failed.value = cause instanceof Error && cause.message ? cause.message : 'Search failed. Try again.';
    results.value = [];
  } finally { if (mine === generation) loading.value = false; }
}
// Results of the previous query are cleared as soon as the text changes: otherwise, during the debounce, a click or
// Enter could pick an option that doesn't match what was typed (for example the wrong order for a refund).
function schedule() {
  window.clearTimeout(timer);
  ++generation; controller?.abort();
  results.value = []; active.value = -1; failed.value = '';
  loading.value = query.value.trim().length >= props.minChars;
  timer = window.setTimeout(run, 250);
}
async function openPanel() {
  if (props.disabled || open.value) return;
  open.value = true;
  await nextTick();
  panel.value?.showPopover?.();
  release = anchor(panel.value!, box.value!, { matchWidth: true });
  if (!results.value.length) void run();
}
function closePanel() {
  if (!open.value) return;
  open.value = false; release?.(); release = null;
  try { panel.value?.hidePopover?.(); } catch { /* hidden */ }
}
function pick(option: EntityOption) {
  if (option.disabled) return;
  known.value.set(option.id, option);
  if (props.multiple) {
    const list = selectedIds.value.includes(option.id) ? selectedIds.value.filter(id => id !== option.id) : [...selectedIds.value, option.id];
    model.value = list;
  } else {
    model.value = option.id;
    closePanel();
    query.value = '';
  }
  emit('pick', option);
}
function remove(id: string) {
  model.value = props.multiple ? selectedIds.value.filter(item => item !== id) : null;
  emit('pick', null);
  void nextTick(() => input.value?.focus());
}
function onKey(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === 'ArrowDown') { event.preventDefault(); if (!open.value) void openPanel(); else move(1); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
  else if (event.key === 'Enter') { if (open.value && active.value >= 0) { event.preventDefault(); event.stopPropagation(); pick(results.value[active.value]); } }
  else if (event.key === 'Escape') { if (open.value) { event.preventDefault(); event.stopPropagation(); closePanel(); } }
  else if (event.key === 'Backspace' && !query.value && props.multiple && selectedIds.value.length) remove(selectedIds.value.at(-1)!);
}
function move(delta: number) {
  if (!results.value.length) return;
  let next = active.value;
  for (let i = 0; i < results.value.length; i++) { next = (next + delta + results.value.length) % results.value.length; if (!results.value[next].disabled) break; }
  active.value = next;
  void nextTick(() => panel.value?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }));
}
function onToggle(event: Event) { if ((event as ToggleEvent).newState === 'closed' && open.value) closePanel(); }
function onBlur(event: FocusEvent) { if (!box.value?.contains(event.relatedTarget as Node) && !panel.value?.contains(event.relatedTarget as Node)) closePanel(); }
onUnmounted(() => { release?.(); controller?.abort(); window.clearTimeout(timer); });
defineExpose({ focus: () => input.value?.focus() });
</script>

<template>
  <div ref="box" class="entity-picker" :data-invalid="invalid || undefined">
    <div v-if="selected.length" class="chips" style="margin-bottom:6px">
      <span v-for="item in selected" :key="item.id" class="chip" :title="item.sub ? item.label + ' · ' + item.sub : item.label">
        <span class="truncate" style="max-width:18rem">{{ item.label }}<template v-if="!multiple && item.sub"> · {{ item.sub }}</template></span>
        <button v-if="!disabled" type="button" :aria-label="'Remove ' + item.label" @click="remove(item.id)"><X :size="13" aria-hidden="true" /></button>
      </span>
    </div>
    <div v-if="showInput" class="input-affix" style="position:relative">
      <span class="affix" style="background:transparent;padding-right:0"><Search :size="15" aria-hidden="true" /></span>
      <input :id="inputId" ref="input" v-model="query" class="input" type="search" role="combobox" autocomplete="off" spellcheck="false"
        :aria-expanded="open" :aria-controls="uid + '-list'" aria-autocomplete="list" :aria-label="label"
        :aria-activedescendant="open && active >= 0 ? uid + '-opt-' + active : undefined" :aria-invalid="invalid || undefined" :aria-describedby="describedby"
        :placeholder="placeholder" :disabled="disabled" @focus="openPanel" @click="openPanel" @input="open ? schedule() : (openPanel(), schedule())" @keydown="onKey" @blur="onBlur">
      <span v-if="loading" class="affix" style="background:transparent"><span class="spinner" aria-hidden="true" /></span>
    </div>
    <div :id="uid + '-list'" ref="panel" popover="manual" class="popover listbox-panel" role="listbox" :aria-multiselectable="multiple || undefined" tabindex="-1" @toggle="onToggle" @mousedown.prevent>
      <p v-if="query.trim().length < minChars" class="listbox-status">Type at least {{ minChars }} characters to search.</p>
      <p v-else-if="loading && !results.length" class="listbox-status" role="status"><span class="spinner" aria-hidden="true" /> Searching…</p>
      <p v-else-if="failed" class="listbox-status" role="alert">{{ failed }} <button type="button" class="link-button" @click="run">Retry</button></p>
      <p v-else-if="!results.length" class="listbox-status" role="status">{{ emptyText }}</p>
      <div v-for="(option, index) in results" :id="uid + '-opt-' + index" :key="option.id" class="option" role="option"
        :aria-selected="selectedIds.includes(option.id)" :aria-disabled="option.disabled || undefined" :data-active="index === active"
        :title="option.disabled ? option.disabledReason : undefined" @mousemove="active = index" @click="pick(option)">
        <span class="option-copy">
          <span class="truncate">{{ option.label }}</span>
          <small v-if="option.sub || option.disabledReason">{{ option.disabled && option.disabledReason ? option.disabledReason : option.sub }}</small>
        </span>
        <span v-if="option.meta" class="badge">{{ option.meta }}</span>
        <Check v-if="selectedIds.includes(option.id)" class="option-check" :size="16" aria-hidden="true" />
      </div>
    </div>
  </div>
</template>
