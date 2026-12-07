<script setup lang="ts">
import type { Component } from 'vue';
defineProps<{ icon?: Component; title: string; description?: string }>();
</script>

<template>
  <div class="empty">
    <span v-if="icon" class="empty-icon" aria-hidden="true"><component :is="icon" :size="22" /></span>
    <p class="empty-title">{{ title }}</p>
    <p v-if="description">{{ description }}</p>
    <div v-if="$slots.default" class="row"><slot /></div>
  </div>
</template>
