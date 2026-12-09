<script setup lang="ts">
import { computed, useId } from 'vue';
import UiField from './ui/UiField.vue';
import { criteriaFromForm, describeCriteria, signupMethodOptions, type CriteriaForm } from '../lib/account-criteria';

// Who qualifies for an automatic gift on a new account: how the account was created (group A) and its email (group B).
const model = defineModel<CriteriaForm>({ required: true });
defineProps<{ errors?: Record<string, string> }>();
const id = useId();
const usesA = computed(() => model.value.methods.length > 0);
const usesB = computed(() => /\S/.test(model.value.domains) || /\S/.test(model.value.emails));
const summary = computed(() => describeCriteria(criteriaFromForm(model.value)));
</script>

<template>
  <fieldset class="criteria" :aria-describedby="id + '-summary'">
    <legend>Who qualifies</legend>
    <p class="field-hint">Leave everything empty to include every new account. Any selection within a group is enough for that group.</p>

    <div class="criteria-group" role="group" :aria-labelledby="id + '-a'">
      <h4 :id="id + '-a'" class="criteria-title">How the account was created</h4>
      <div class="criteria-checks">
        <label v-for="option in signupMethodOptions" :key="option.value" class="check">
          <input v-model="model.methods" type="checkbox" :value="option.value">
          <span class="check-copy"><strong>{{ option.label }}</strong><small>{{ option.hint }}</small></span>
        </label>
      </div>
    </div>

    <div v-if="usesA && usesB" class="criteria-join">
      <span class="criteria-title" :id="id + '-join'">Combine the groups</span>
      <div class="segmented" role="group" :aria-labelledby="id + '-join'">
        <button type="button" :aria-pressed="model.join === 'and'" @click="model.join = 'and'">Both must match</button>
        <button type="button" :aria-pressed="model.join === 'or'" @click="model.join = 'or'">Either is enough</button>
      </div>
    </div>

    <div class="criteria-group" role="group" :aria-labelledby="id + '-b'">
      <h4 :id="id + '-b'" class="criteria-title">Email address</h4>
      <div class="form-grid">
        <UiField label="Email domains" hint="One per line, for example example.com. Subdomains are included." optional :error="errors?.domains" v-slot="{ id: fieldId, describedby, invalid }">
          <textarea :id="fieldId" v-model="model.domains" class="textarea" rows="3" spellcheck="false" autocapitalize="off" :aria-describedby="describedby" :aria-invalid="invalid" placeholder="example.com" />
        </UiField>
        <UiField label="Full email addresses" hint="One per line." optional :error="errors?.emails" v-slot="{ id: fieldId, describedby, invalid }">
          <textarea :id="fieldId" v-model="model.emails" class="textarea" rows="3" spellcheck="false" autocapitalize="off" :aria-describedby="describedby" :aria-invalid="invalid" placeholder="name@example.com" />
        </UiField>
      </div>
      <p class="field-hint">Accounts without an email, such as many created by an administrator, never match an email condition.</p>
    </div>

    <p :id="id + '-summary'" class="criteria-summary" aria-live="polite"><span>Qualifies:</span> {{ summary }}</p>
  </fieldset>
</template>

<style scoped>
.criteria { border: 1px solid var(--border); border-radius: var(--radius-md); padding: var(--space-4); margin: 0; display: grid; gap: var(--space-4); min-width: 0; }
.criteria legend { padding: 0 var(--space-2); margin-left: calc(var(--space-2) * -1); }
.criteria > .field-hint { margin-top: calc(var(--space-3) * -1); }
.criteria-group { display: grid; gap: var(--space-3); }
.criteria-title { font-size: var(--text-sm); font-weight: var(--weight-semibold); color: var(--text-2); margin: 0; }
.criteria-checks { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: var(--space-3); }
.criteria-join { display: flex; align-items: center; gap: var(--space-3); flex-wrap: wrap; padding: var(--space-3); border-radius: var(--radius-sm); background: var(--surface-sunken); }
.criteria .form-grid { align-items: start; }
.criteria-summary { margin: 0; font-size: var(--text-sm); color: var(--text); }
.criteria-summary span { color: var(--text-2); }
</style>
