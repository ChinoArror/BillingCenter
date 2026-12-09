<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { X } from '@lucide/vue';
import { confirmQueue, settleConfirm } from '../../lib/confirm';

// Centered modal for confirmations. showModal(): top layer, focus trap, Escape cancels, page inert, focus restored.
const dialog = ref<HTMLDialogElement | null>(null);
const reasonInput = ref<HTMLTextAreaElement | null>(null);
const current = computed(() => confirmQueue[0]);
const reason = ref('');
const error = ref('');
let shownId = 0;
let opener: HTMLElement | null = null;

watch(current, async request => {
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
    if (value.length < 3 || value.length > 300) { error.value = 'Enter 3–300 characters explaining why, for example “Customer asked by email on 3 Dec”.'; reasonInput.value?.focus(); return; }
    settleConfirm(request.id, value);
  } else settleConfirm(request.id, '');
}
function cancel() { if (current.value) settleConfirm(current.value.id, null); }
function onClose() { settleConfirm(shownId, null); opener?.focus?.(); opener = null; }
function onClick(event: MouseEvent) { if (event.target === dialog.value) dialog.value?.close(); }
function onKeydown(event: KeyboardEvent) { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) confirm(); }
</script>

<template>
  <dialog ref="dialog" class="modal" aria-labelledby="confirm-title" aria-describedby="confirm-message" @close="onClose" @click="onClick">
    <form v-if="current" class="modal-card" novalidate @submit.prevent="confirm" @keydown="onKeydown">
      <header class="modal-head">
        <div><h2 id="confirm-title">{{ current.title }}</h2></div>
        <button type="button" class="btn btn-icon" aria-label="Close dialog" @click="dialog?.close()"><X :size="18" aria-hidden="true" /></button>
      </header>
      <div class="modal-body">
        <p id="confirm-message" style="white-space: pre-line">{{ current.message }}</p>
        <label v-if="current.reason" class="field">
          <span class="field-label">{{ current.reasonLabel }} <span class="field-tag">Required · recorded in the audit log</span></span>
          <textarea ref="reasonInput" v-model="reason" :data-suggest="current.suggestion" class="textarea" rows="3" maxlength="300" :aria-invalid="!!error" aria-describedby="confirm-error confirm-hint" />
          <span id="confirm-hint" class="field-hint">Example: “Duplicate charge reported in ticket 4821”. 3–300 characters.</span>
          <span v-if="error" id="confirm-error" class="field-error" role="alert">{{ error }}</span>
        </label>
      </div>
      <footer class="modal-foot">
        <button type="button" class="btn btn-secondary" @click="cancel">Cancel</button>
        <button type="submit" :class="['btn', current.tone === 'danger' ? 'btn-danger' : 'btn-primary']" :autofocus="!current.reason">{{ current.confirmLabel }}</button>
      </footer>
    </form>
  </dialog>
</template>
