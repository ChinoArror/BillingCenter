<script setup lang="ts">
import { computed } from 'vue';
import { initials } from '../lib/format';
// Consistent App identity: generated monogram colour from the App ID plus the readable name.
const props = withDefaults(defineProps<{ appId: string; name?: string | null; sub?: string; size?: number }>(), { size: 40 });
const palette = ['#4f46e5', '#0e7490', '#047857', '#b45309', '#be185d', '#475569', '#6d28d9', '#1d4ed8'];
const color = computed(() => palette[[...props.appId].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % palette.length]);
const label = computed(() => props.name || props.appId);
</script>

<template>
  <span class="row" style="flex-wrap:nowrap;min-width:0;gap:12px">
    <span class="app-icon" :style="{ background: color, width: size + 'px', height: size + 'px', fontSize: Math.round(size / 2.8) + 'px' }" aria-hidden="true">{{ initials(label) }}</span>
    <span class="cell-main" style="display:grid;min-width:0"><span class="truncate" style="font-weight:var(--weight-medium)">{{ label }}</span><span v-if="sub" class="subtle-text truncate">{{ sub }}</span></span>
  </span>
</template>
