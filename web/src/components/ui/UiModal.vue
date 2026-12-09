<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { X } from '@lucide/vue';

// Centered modal dialog for blocking tasks and details. Always viewport-centered (top layer), never inside a card.
const props = withDefaults(defineProps<{ open: boolean; title: string; description?: string; size?: 'md' | 'lg' | 'product' }>(), { size: 'md' });
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement | null>(null);
const titleId = 'modal-' + Math.random().toString(36).slice(2, 8);
let opener: HTMLElement | null = null;
watch(() => props.open, async open => {
  await nextTick();
  const el = dialog.value;
  if (!el) return;
  if (open && !el.open) { opener = document.activeElement as HTMLElement | null; el.showModal(); }
  else if (!open && el.open) el.close();
}, { immediate: true });
function onClose() { if (props.open) emit('close'); opener?.focus?.(); opener = null; }
function onClick(event: MouseEvent) { if (event.target === dialog.value) dialog.value?.close(); }
</script>

<template>
  <dialog ref="dialog" class="modal" :data-size="size" :aria-labelledby="titleId" @close="onClose" @click="onClick">
    <div class="modal-card">
      <header class="modal-head">
        <div style="min-width:0"><h2 :id="titleId">{{ title }}</h2><p v-if="description">{{ description }}</p></div>
        <button type="button" class="btn btn-icon" aria-label="Close dialog" @click="dialog?.close()"><X :size="18" aria-hidden="true" /></button>
      </header>
      <div class="modal-body"><slot /></div>
      <footer v-if="$slots.footer" class="modal-foot"><slot name="footer" /></footer>
    </div>
  </dialog>
</template>
