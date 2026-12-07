<script setup lang="ts">
import { Lock, LogIn, RefreshCw, WifiOff } from '@lucide/vue';
import type { LoadState } from '../../lib/resource';
import { loginPath } from '../../lib/session';

// Renders the non-data states of a resource consistently; renders the default slot when data is available
// (also while refreshing, so existing data stays visible).
const props = withDefaults(defineProps<{ state: LoadState; error?: string; hasData?: boolean; skeletonRows?: number; label?: string }>(), { skeletonRows: 4, label: 'content' });
const emit = defineEmits<{ retry: [] }>();
</script>

<template>
  <div v-if="(state === 'loading' || state === 'idle') && !hasData" class="stack-sm" role="status" :aria-label="'Loading ' + label">
    <span v-for="n in skeletonRows" :key="n" class="skeleton" :style="{ height: '40px', opacity: 1 - n * 0.15 }" />
    <span class="sr-only">Loading {{ label }}…</span>
  </div>
  <div v-else-if="state === 'signed-out'" class="callout" data-tone="neutral">
    <LogIn :size="18" aria-hidden="true" />
    <div class="callout-body"><strong>Your session has ended</strong><span>Sign in again to see this {{ label }}.</span>
      <div class="callout-actions"><a class="btn btn-primary btn-sm" :href="loginPath()">Sign in</a></div></div>
  </div>
  <div v-else-if="state === 'denied'" class="callout" data-tone="warning">
    <Lock :size="18" aria-hidden="true" />
    <div class="callout-body"><strong>You don’t have access to this {{ label }}</strong><span>{{ error || 'Ask the platform Owner to grant the permission you need.' }}</span></div>
  </div>
  <div v-else-if="(state === 'error' || state === 'unavailable') && !hasData" class="callout" data-tone="danger">
    <WifiOff :size="18" aria-hidden="true" />
    <div class="callout-body"><strong>Couldn’t load this {{ label }}</strong><span>{{ error }}</span>
      <div class="callout-actions"><button type="button" class="btn btn-secondary btn-sm" @click="emit('retry')"><RefreshCw :size="14" aria-hidden="true" /> Try again</button></div></div>
  </div>
  <template v-else>
    <div v-if="(state === 'error' || state === 'unavailable') && hasData" class="callout" data-tone="warning" style="margin-bottom:12px">
      <WifiOff :size="18" aria-hidden="true" />
      <div class="callout-body"><strong>Showing the last loaded data</strong><span>{{ error }}</span>
        <div class="callout-actions"><button type="button" class="btn btn-secondary btn-sm" @click="emit('retry')">Try again</button></div></div>
    </div>
    <slot />
  </template>
</template>
