<script setup lang="ts">
import { Moon, Sun } from '@lucide/vue';
import type { ThemeMode } from '../lib/theme';

defineProps<{
  theme: ThemeMode;
}>();

const emit = defineEmits<{
  change: [mode: ThemeMode];
}>();
</script>

<template>
  <div class="ui-theme-toggle" role="group" aria-label="Color theme">
    <button
      type="button"
      class="ui-theme-option"
      :aria-pressed="theme === 'light'"
      aria-label="Switch to light mode"
      @click="emit('change', 'light')"
    >
      <Sun :size="16" :stroke-width="1.75" aria-hidden="true" />
      <span class="theme-label">Light</span>
    </button>
    <button
      type="button"
      class="ui-theme-option"
      :aria-pressed="theme === 'dark'"
      aria-label="Switch to dark mode"
      @click="emit('change', 'dark')"
    >
      <Moon :size="16" :stroke-width="1.75" aria-hidden="true" />
      <span class="theme-label">Dark</span>
    </button>
  </div>
</template>
