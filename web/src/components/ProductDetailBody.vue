<script setup lang="ts">
// The product detail content shared by the store window, the detail page and the admin preview.
import { Check } from '@lucide/vue';
import type { ImageRatio } from '../lib/api-types';
import RichText from './RichText.vue';

defineProps<{ title: string; summary?: string | null; body?: string | null; images: string[]; imageRatios: ImageRatio[]; features: string[]; headingLevel?: 1 | 2; hideTitle?: boolean }>();
const ratioCss = (ratio: ImageRatio | undefined) => (ratio ?? '16:9').replace(':', ' / ');
</script>

<template>
  <article class="product-detail-body stack-lg">
    <header v-if="!hideTitle || summary" class="stack-sm">
      <component :is="headingLevel === 2 ? 'h2' : 'h1'" v-if="!hideTitle" class="product-detail-title">{{ title }}</component>
      <p v-if="summary" class="muted product-detail-summary">{{ summary }}</p>
    </header>
    <div v-if="images.length" class="product-gallery">
      <img v-for="(image, index) in images" :key="image" :src="image" alt="" loading="lazy" :style="{ aspectRatio: ratioCss(imageRatios[index]) }" :data-ratio="imageRatios[index] ?? '16:9'">
    </div>
    <RichText :source="body" />
    <section v-if="features.length" class="stack-sm"><h3 class="product-detail-subtitle">What’s included</h3>
      <ul class="feature-list"><li v-for="feature in features" :key="feature"><Check :size="16" aria-hidden="true" />{{ feature }}</li></ul></section>
  </article>
</template>
