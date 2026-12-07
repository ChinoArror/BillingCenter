<script setup lang="ts">
import { Copy } from '@lucide/vue';
import { toast } from '../../lib/toast';
const props = withDefaults(defineProps<{ value: string; display?: string; label?: string }>(), { label: 'Copy' });
async function copy() {
  try { await navigator.clipboard.writeText(props.value); toast('Copied to the clipboard.'); }
  catch { toast('Copy failed. Select the text and copy it manually.', 'error'); }
}
</script>

<template>
  <span class="copyable"><code class="code-inline" :title="value">{{ display ?? value }}</code>
    <span class="tip"><button type="button" class="btn btn-icon btn-sm" style="width:26px;min-height:26px" :aria-label="label + ' ' + value" @click="copy"><Copy :size="13" aria-hidden="true" /></button><span class="tip-bubble" aria-hidden="true">{{ label }}</span></span>
  </span>
</template>
