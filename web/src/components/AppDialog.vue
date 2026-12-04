<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { X } from '@lucide/vue';

const props = defineProps<{
  open: boolean;
  title: string;
  titleId: string;
}>();

const emit = defineEmits<{
  close: [];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
let removeFallbackListeners: (() => void) | null = null;

function syncOpen(isOpen: boolean) {
  const dlg = dialogRef.value;
  if (!dlg) return;
  if (isOpen && !dlg.open) {
    dlg.showModal();
  } else if (!isOpen && dlg.open) {
    dlg.close();
  }
}

watch(
  () => props.open,
  (isOpen) => syncOpen(isOpen),
);

onMounted(() => {
  const dlg = dialogRef.value;
  if (!dlg) return;
  if (props.open) syncOpen(true);

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    let pressedOutside = false;
    const isOutside = (event: PointerEvent) => {
      const rect = dlg.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    const onPointerDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutside && isOutside(event)) {
        dlg.close();
      }
      pressedOutside = false;
    };
    dlg.addEventListener('pointerdown', onPointerDown);
    dlg.addEventListener('pointerup', onPointerUp);
    removeFallbackListeners = () => {
      dlg.removeEventListener('pointerdown', onPointerDown);
      dlg.removeEventListener('pointerup', onPointerUp);
    };
  }
});

onUnmounted(() => {
  removeFallbackListeners?.();
});

function handleNativeClose() {
  if (props.open) emit('close');
}
</script>

<template>
  <dialog
    ref="dialogRef"
    class="ac-dialog"
    closedby="any"
    :aria-labelledby="titleId"
    @close="handleNativeClose"
  >
    <div class="dialog-inner">
      <div class="dialog-head">
        <h2 :id="titleId" class="dialog-title">{{ title }}</h2>
        <button
          type="button"
          class="ui-icon-button"
          aria-label="Close dialog"
          @click="dialogRef?.close()"
        >
          <X :size="18" :stroke-width="1.75" aria-hidden="true" />
        </button>
      </div>
      <div class="dialog-body">
        <slot />
      </div>
      <div v-if="$slots.actions" class="dialog-actions">
        <slot name="actions" />
      </div>
    </div>
  </dialog>
</template>
