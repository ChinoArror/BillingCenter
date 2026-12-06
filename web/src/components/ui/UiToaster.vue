<script setup lang="ts">
import { CheckCircle2, Info, TriangleAlert, X } from '@lucide/vue';
import { dismissToast, toasts } from '../../lib/toast';
</script>

<template>
  <div class="ui-toaster" role="status" aria-live="polite" aria-atomic="false">
    <div v-for="item in toasts" :key="item.id" class="ui-toast" :data-tone="item.tone">
      <CheckCircle2 v-if="item.tone === 'success'" :size="18" aria-hidden="true" />
      <TriangleAlert v-else-if="item.tone === 'error'" :size="18" aria-hidden="true" />
      <Info v-else :size="18" aria-hidden="true" />
      <span>{{ item.message }}</span>
      <button type="button" class="ui-icon-button" style="inline-size:28px;block-size:28px;color:inherit;background:transparent"
        aria-label="Dismiss" @click="dismissToast(item.id)"><X :size="15" aria-hidden="true" /></button>
    </div>
  </div>
</template>
