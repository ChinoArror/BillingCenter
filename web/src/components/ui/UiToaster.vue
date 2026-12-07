<script setup lang="ts">
import { CheckCircle2, Info, TriangleAlert, X } from '@lucide/vue';
import { dismissToast, toasts } from '../../lib/toast';
</script>

<template>
  <section class="toaster" aria-label="Notifications" aria-live="polite" aria-relevant="additions">
    <div v-for="item in toasts" :key="item.id" class="toast" :data-tone="item.tone" :role="item.tone === 'error' ? 'alert' : 'status'">
      <CheckCircle2 v-if="item.tone === 'success'" :size="18" aria-hidden="true" />
      <TriangleAlert v-else-if="item.tone === 'error'" :size="18" aria-hidden="true" />
      <Info v-else :size="18" aria-hidden="true" />
      <div class="toast-msg">
        <span>{{ item.message }}</span>
        <small v-if="item.detail" style="opacity:.85">{{ item.detail }}</small>
        <button v-if="item.action" type="button" class="toast-action" @click="item.action.run(); dismissToast(item.id)">{{ item.action.label }}</button>
      </div>
      <button type="button" class="toast-close" aria-label="Dismiss notification" @click="dismissToast(item.id)"><X :size="15" aria-hidden="true" /></button>
    </div>
  </section>
</template>
