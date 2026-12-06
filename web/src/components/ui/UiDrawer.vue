<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { X } from '@lucide/vue';

// Side sheet for configuration and secondary workflows. Uses dialog.showModal(): focus is trapped,
// Escape closes, the page behind is inert and scroll-locked, and focus returns to the opener.
const props = defineProps<{ open: boolean; title: string }>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement | null>(null);
let opener: HTMLElement | null = null;

watch(() => props.open, async (open) => {
  await nextTick();
  const el = dialog.value;
  if (!el) return;
  if (open && !el.open) { opener = document.activeElement as HTMLElement | null; el.showModal(); }
  else if (!open && el.open) el.close();
}, { immediate: true });

function onClose() {
  emit('close');
  opener?.focus?.();
  opener = null;
}
function onClick(event: MouseEvent) {
  if (event.target === dialog.value) dialog.value?.close();
}
</script>

<template>
  <dialog ref="dialog" class="ui-drawer" :aria-label="title" @close="onClose" @click="onClick">
    <div class="ui-drawer-inner">
      <header class="ui-drawer-head">
        <h2>{{ title }}</h2>
        <button type="button" class="ui-icon-button" aria-label="Close" @click="dialog?.close()"><X :size="18" aria-hidden="true" /></button>
      </header>
      <div class="ui-drawer-body"><slot /></div>
      <footer v-if="$slots.footer" class="ui-drawer-foot"><slot name="footer" /></footer>
    </div>
  </dialog>
</template>
