<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { AlertOctagon } from '@lucide/vue';
import { bytes, dateOnly } from '../lib/format';
import { identity } from '../lib/session';

// Red notice at the top of the person's Billing panel while their stored data is above their storage limit:
// uploads are paused, and files above the limit are removed after the deadline unless they free space or add storage.
type Status = { over: boolean; state?: 'over' | 'removing'; deadline_at?: number; used_bytes?: number; limit_bytes?: number; over_bytes?: number; removals_requested?: number };
const props = defineProps<{ base: string }>();
const status = ref<Status | null>(null);
// Asked once the session is known (it may still be loading when the panel first renders).
watch(() => identity.value?.principal_kind, async kind => {
  if (!kind || kind === 'admin' || status.value) return;
  const response = await fetch('/v1/me/storage-status', { credentials: 'same-origin' }).catch(() => null);
  if (response?.ok) status.value = await response.json();
}, { immediate: true });
const removing = computed(() => status.value?.state === 'removing' || (status.value?.deadline_at ?? Infinity) * 1000 <= Date.now());
</script>

<template>
  <div v-if="status?.over" class="over-limit" role="alert">
    <AlertOctagon :size="20" aria-hidden="true" class="over-limit-icon" />
    <div class="over-limit-body">
      <strong>{{ removing ? 'Files above your storage limit are being removed' : 'Your storage is over its limit' }}</strong>
      <span>You’re using {{ bytes(status.used_bytes ?? 0) }} of {{ bytes(status.limit_bytes ?? 0) }} ({{ bytes(status.over_bytes ?? 0) }} over). Uploads are paused; your files can still be opened and deleted.
        <template v-if="!removing"> If you’re still over the limit on <strong>{{ dateOnly(status.deadline_at ?? null) }}</strong>, files above the limit will be removed.</template>
        <template v-else> The Apps that store them are deleting {{ status.removals_requested }} file{{ status.removals_requested === 1 ? '' : 's' }} until you’re back under the limit.</template></span>
      <div class="over-limit-actions">
        <a class="btn btn-sm over-limit-primary" href="/store#storage">Add storage</a>
        <a class="btn btn-secondary btn-sm" :href="props.base + '/storage'">See what uses space</a>
        <a class="btn btn-ghost btn-sm" href="/user/docs/en/usage.html#storage-over-limit">Learn more</a>
      </div>
    </div>
  </div>
</template>

<style scoped>
.over-limit { display: flex; gap: 12px; align-items: flex-start; padding: 14px 16px; margin-bottom: var(--space-5, 20px); border-radius: var(--radius-md, 10px);
  background: color-mix(in srgb, var(--danger, #dc2626) 9%, var(--surface)); border: 1px solid color-mix(in srgb, var(--danger, #dc2626) 45%, transparent); }
.over-limit-icon { color: var(--danger, #dc2626); flex: none; margin-top: 1px; }
.over-limit-body { display: grid; gap: 4px; min-width: 0; }
.over-limit-body > strong { color: var(--danger, #dc2626); font-size: var(--text-md, 15px); }
.over-limit-body > span { color: var(--text); font-size: var(--text-sm, 14px); line-height: 1.5; }
.over-limit-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
.over-limit-primary { background: var(--danger, #dc2626); color: #fff; border: 0; }
.over-limit-primary:hover { filter: brightness(1.06); }
</style>
