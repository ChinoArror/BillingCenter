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
      <div class="drawer-body"><slot /></div>
      <footer v-if="$slots.footer" class="drawer-foot"><slot name="footer" /></footer>
    </div>
  </dialog>
</template>
