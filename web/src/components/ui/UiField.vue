<script setup lang="ts">
import { useId } from 'vue';
import { AlertCircle } from '@lucide/vue';

// Label + control + guidance + inline error. The slot receives ids to wire aria-describedby / aria-invalid.
const props = withDefaults(defineProps<{ label: string; hint?: string; error?: string; required?: boolean; optional?: boolean; docs?: string; as?: 'label' | 'div' }>(), { as: 'div' });
const id = useId();
const controlId = id + '-control';
const hintId = id + '-hint';
const errorId = id + '-error';
const describedby = () => [props.hint ? hintId : '', props.error ? errorId : ''].filter(Boolean).join(' ') || undefined;
</script>

<template>
  <div class="field">
    <label class="field-label" :for="controlId">
      <span>{{ label }}</span>
      <span v-if="required" class="field-tag">Required</span>
      <span v-else-if="optional" class="field-tag">Optional</span>
    </label>
    <slot :id="controlId" :describedby="describedby()" :invalid="Boolean(error)" />
    <span v-if="hint" :id="hintId" class="field-hint">{{ hint }}<template v-if="docs"> <a :href="docs" target="_blank" rel="noopener">Learn more</a></template></span>
    <span v-if="error" :id="errorId" class="field-error" role="alert"><AlertCircle :size="14" aria-hidden="true" style="margin-top:2px;flex:none" />{{ error }}</span>
  </div>
</template>
