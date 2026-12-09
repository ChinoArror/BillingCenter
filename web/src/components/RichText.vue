<script setup lang="ts">
// Renders a product description written in the small formatting syntax (lib/rich-text.ts) as real elements.
import { computed, h, type VNode } from 'vue';
import { parseRichText, type Inline } from '../lib/rich-text';

const props = defineProps<{ source: string | null | undefined }>();
const inline = (items: Inline[]): (VNode | string)[] => items.map(item =>
  item.kind === 'strong' ? h('strong', item.text) : item.kind === 'em' ? h('em', item.text)
    : item.kind === 'link' ? h('a', { href: item.href, target: '_blank', rel: 'noopener noreferrer' }, item.text) : item.text);
const Rendered = () => parseRichText(props.source).map(block =>
  block.kind === 'heading' ? h(block.level === 2 ? 'h3' : 'h4', inline(block.inlines))
    : block.kind === 'list' ? h(block.ordered ? 'ol' : 'ul', block.items.map(item => h('li', inline(item))))
      : h('p', inline(block.inlines)));
const empty = computed(() => !parseRichText(props.source).length);
</script>

<template><div v-if="!empty" class="prose rich-text"><Rendered /></div></template>
