<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { useValidationEpoch } from '../../lib/forms';
import { AlertCircle } from '@lucide/vue';

// Label + control + guidance + inline error. The slot receives ids to wire aria-describedby / aria-invalid.
const props = withDefaults(defineProps<{ label: string; hint?: string; error?: string; required?: boolean; optional?: boolean; docs?: string; as?: 'label' | 'div' }>(), { as: 'div' });
const id = useId();
const controlId = id + '-control';
const hintId = id + '-hint';
const errorId = id + '-error';
// Editing the field hides its error until the page validates again (new error text or a new validation epoch).
const epoch = useValidationEpoch();
const edited = ref(false);
watch(() => [props.error, epoch?.value], () => { edited.value = false; });
const shown = computed(() => edited.value ? '' : props.error);
function onEdit() { if (props.error) edited.value = true; }
const describedby = () => [props.hint ? hintId : '', shown.value ? errorId : ''].filter(Boolean).join(' ') || undefined;
</script>

<template>
  <div class="field" @input="onEdit" @change="onEdit">
    <label class="field-label" :for="controlId">
      <span>{{ label }}</span>
      <span v-if="required" class="field-tag">Required</span>
      <span v-else-if="optional" class="field-tag">Optional</span>
    </label>
    <slot :id="controlId" :describedby="describedby()" :invalid="Boolean(shown)" />
    <span v-if="hint" :id="hintId" class="field-hint">{{ hint }}<template v-if="docs"> <a :href="docs" target="_blank" rel="noopener">Learn more</a></template></span>
    <span v-if="shown" :id="errorId" class="field-error" role="alert"><AlertCircle :size="14" aria-hidden="true" style="margin-top:2px;flex:none" />{{ shown }}</span>
  </div>
</template>
