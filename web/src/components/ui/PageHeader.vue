<script setup lang="ts">
defineProps<{ title: string; description?: string; crumbs?: Array<{ label: string; href?: string }> }>();
</script>

<template>
  <header class="page-head">
    <div class="page-head-copy">
      <nav v-if="crumbs?.length" class="crumbs" aria-label="Breadcrumb">
        <template v-for="(crumb, index) in crumbs" :key="crumb.label"><a v-if="crumb.href" :href="crumb.href">{{ crumb.label }}</a><span v-else>{{ crumb.label }}</span><span v-if="index < crumbs.length - 1" aria-hidden="true">/</span></template>
      </nav>
      <h1>{{ title }}</h1>
      <p v-if="description">{{ description }}</p>
    </div>
    <div v-if="$slots.default" class="page-head-actions"><slot /></div>
  </header>
</template>
