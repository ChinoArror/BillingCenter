<script setup lang="ts">
// Icon-only control: always has an accessible name and a hover/focus tooltip with the same text.
withDefaults(defineProps<{ label: string; place?: 'top' | 'bottom'; tone?: 'default' | 'danger'; disabled?: boolean; type?: 'button' | 'submit' }>(), { place: 'top', tone: 'default', type: 'button' });
</script>

<template>
  <span class="tip" :data-place="place">
    <button :type="type" class="btn btn-icon" :aria-label="label" :disabled="disabled" :style="tone === 'danger' ? 'color:var(--danger)' : undefined"><slot /></button>
    <span class="tip-bubble" aria-hidden="true">{{ label }}</span>
  </span>
</template>
