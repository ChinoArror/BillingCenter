<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { X } from '@lucide/vue';
import { confirmQueue, settleConfirm } from '../../lib/confirm';

// Renders the head of the confirm queue as a modal dialog (showModal: focus trap, Escape, inert page).
const dialog = ref<HTMLDialogElement | null>(null);
const reasonInput = ref<HTMLInputElement | null>(null);
const current = computed(() => confirmQueue[0]);
const reason = ref('');
const error = ref('');
let shownId = 0;
let opener: HTMLElement | null = null;

watch(current, async (request) => {
  await nextTick();
  const el = dialog.value;
  if (!el) return;
  if (request) {
    shownId = request.id; reason.value = ''; error.value = '';
    if (!el.open) { opener = document.activeElement as HTMLElement | null; el.showModal(); }
    await nextTick();
    if (request.reason) reasonInput.value?.focus();
  } else if (el.open) el.close();
}, { immediate: true });

function confirm() {
  const request = current.value;
  if (!request) return;
  if (request.reason) {
    const value = reason.value.trim();
    if (value.length < 3 || value.length > 300) { error.value = 'Enter a reason between 3 and 300 characters, for example "Requested by the owner".'; reasonInput.value?.focus(); return; }
    settleConfirm(request.id, value);
  } else settleConfirm(request.id, '');
}
function cancel() { if (current.value) settleConfirm(current.value.id, null); }
function onClose() {
  settleConfirm(shownId, null);
  opener?.focus?.(); opener = null;
}
function onClick(event: MouseEvent) { if (event.target === dialog.value) dialog.value?.close(); }
</script>

<template>
  <dialog ref="dialog" class="ui-modal" :data-tone="current?.tone" aria-labelledby="ui-confirm-title" @close="onClose" @click="onClick">
    <form v-if="current" class="ui-modal-inner" novalidate @submit.prevent="confirm">
      <header class="ui-modal-head">
        <h2 id="ui-confirm-title">{{ current.title }}</h2>
        <button type="button" class="ui-icon-button" aria-label="Close" @click="dialog?.close()"><X :size="18" aria-hidden="true" /></button>
      </header>
      <div class="ui-modal-body">
        <p style="white-space: pre-line; margin: 0">{{ current.message }}</p>
        <label v-if="current.reason" class="field">
          <span>{{ current.reasonLabel }}</span>
          <input ref="reasonInput" v-model="reason" class="ui-input" maxlength="300" :aria-invalid="!!error" aria-describedby="ui-confirm-error" />
        </label>
        <p v-if="error" id="ui-confirm-error" class="field-error" role="alert">{{ error }}</p>
      </div>
      <footer class="ui-modal-foot">
        <button type="button" class="ui-button-secondary" @click="cancel">Cancel</button>
        <button type="submit" :class="current.tone === 'danger' ? 'ui-button-danger' : 'ui-button-primary'" :autofocus="!current.reason">{{ current.confirmLabel }}</button>
      </footer>
    </form>
  </dialog>
</template>
