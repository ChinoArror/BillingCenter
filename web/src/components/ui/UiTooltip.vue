<script setup lang="ts">
import { useId } from 'vue';
defineProps<{ text: string }>();
const id = useId();
</script>

<!-- Supplementary text only: the anchored control must make sense without it. -->
<template>
  <span class="ui-tooltip-anchor" :aria-describedby="id">
    <slot />
    <span :id="id" role="tooltip" class="ui-tooltip">{{ text }}</span>
  </span>
</template>
