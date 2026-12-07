<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { X } from '@lucide/vue';
import { askConfirm } from '../../lib/confirm';

// Side panel for create/edit/detail tasks: modal dialog (focus trap, Escape, inert page, scroll lock, focus restore),
// independently scrolling body and a sticky action footer. With `dirty`, closing asks before discarding changes.
const props = withDefaults(defineProps<{ open: boolean; title: string; description?: string; size?: 'md' | 'lg'; dirty?: boolean; busy?: boolean }>(), { size: 'md' });
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement | null>(null);
const titleId = 'drawer-' + Math.random().toString(36).slice(2, 8);
let opener: HTMLElement | null = null;

watch(() => props.open, async open => {
  await nextTick();
  const el = dialog.value;
  if (!el) return;
  if (open && !el.open) {
    opener = document.activeElement as HTMLElement | null;
    el.showModal();
    await nextTick();
    el.querySelector<HTMLElement>('[autofocus], .drawer-body input:not([type=hidden]):not([disabled]), .drawer-body select, .drawer-body textarea, .drawer-body button')?.focus();
  } else if (!open && el.open) el.close();
}, { immediate: true });

async function requestClose() {
  if (props.busy) return;
  if (props.dirty && !await askConfirm('Your changes in this panel have not been saved.', { title: 'Discard changes?', confirmLabel: 'Discard', tone: 'danger' })) return;
  emit('close');
}
function onCancel(event: Event) { event.preventDefault(); void requestClose(); }
function onClose() { if (props.open) emit('close'); opener?.focus?.(); opener = null; }
function onClick(event: MouseEvent) { if (event.target === dialog.value) void requestClose(); }

// Enter in a single-line field moves to the next field; in the last field it runs the footer's primary action when
// that is enabled (the same behaviour as AuthCenter forms). Textareas, IME composition, comboboxes and pickers keep
// their own Enter handling.
const fieldSelector = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=file]):not(:disabled):not([readonly]), select:not(:disabled)';
function enterToNext(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
  const target = event.target as HTMLElement;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement) || !target.matches(fieldSelector)) return;
  if (target.getAttribute('role') === 'combobox' || target.closest('[role="combobox"], .picker, .entity-picker')) return;
  const body = event.currentTarget as HTMLElement;
  const fields = Array.from(body.querySelectorAll<HTMLElement>(fieldSelector))
    .filter(el => el.offsetParent !== null && el.getAttribute('role') !== 'combobox' && el.tabIndex >= 0);
  const index = fields.indexOf(target);
  if (index < 0) return;
  event.preventDefault();
  if (index < fields.length - 1) { fields[index + 1].focus(); return; }
  const primary = dialog.value?.querySelector<HTMLButtonElement>('.drawer-foot .btn-primary, .drawer-foot .btn-danger');
  if (primary && !primary.disabled) primary.click();
}
</script>

<template>
  <dialog ref="dialog" class="drawer" :data-size="size" :aria-labelledby="titleId" @cancel="onCancel" @close="onClose" @click="onClick">
    <div class="drawer-card">
      <header class="drawer-head">
        <div style="min-width:0">
          <h2 :id="titleId">{{ title }}</h2>
          <p v-if="description">{{ description }}</p>
        </div>
        <button type="button" class="btn btn-icon" aria-label="Close panel" :disabled="busy" @click="requestClose"><X :size="18" aria-hidden="true" /></button>
      </header>
      <div class="drawer-steps-slot"><slot name="steps" /></div>
      <div class="drawer-body" @keydown="enterToNext"><slot /></div>
      <footer v-if="$slots.footer" class="drawer-foot"><slot name="footer" /></footer>
    </div>
  </dialog>
</template>
