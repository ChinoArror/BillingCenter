<script setup lang="ts">
// Owner-only: the administrator contact shown by Aryuki Account when someone's account or App access is on hold
// (sign-in page, App access page). The preview below is the same block people see.
import { computed, onMounted, ref } from 'vue';
import { LifeBuoy, Mail, ExternalLink } from '@lucide/vue';
import { adminGet, adminSend, describeError } from '../../lib/admin-api';
import { dateTime } from '../../lib/format';
import { useFieldErrors } from '../../lib/forms';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import UiField from '../../components/ui/UiField.vue';

type Contact = { heading: string; message: string; email: string | null; url: string | null; hours: string | null; version: number; updated_at?: number };
const loaded = ref<Contact | null>(null);
const failed = ref('');
const form = ref({ heading: '', message: '', email: '', url: '', hours: '', reason: '' });
const errors = useFieldErrors();
const busy = ref(false);
const preview = computed(() => ({ heading: form.value.heading.trim() || 'Contact the administrator', message: form.value.message.trim(),
  email: form.value.email.trim(), url: form.value.url.trim(), hours: form.value.hours.trim() }));

async function load() {
  const result = await adminGet<Contact>('/v1/admin/support-contact');
  if (!result.ok) { failed.value = describeError(result.code); return; }
  loaded.value = result.data;
  const c = result.data;
  form.value = { heading: c.heading, message: c.message, email: c.email ?? '', url: c.url ?? '', hours: c.hours ?? '', reason: '' };
}
async function save() {
  const f = form.value; const e: Record<string, string> = {};
  if (!f.heading.trim()) e.heading = 'Enter a heading, for example “Contact the administrator”.';
  if (!f.message.trim()) e.message = 'Tell people what to do, in one or two sentences.';
  if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) e.email = 'Enter an email address like support@example.com.';
  if (f.url.trim() && !/^https:\/\/\S+$/.test(f.url.trim())) e.url = 'Enter a link starting with https://.';
  if (!f.email.trim() && !f.url.trim()) e.email = 'Give an email address, a link, or both.';
  if (f.reason.trim().length < 3) e.reason = 'Enter an audit reason of at least 3 characters.';
  errors.value = e; if (Object.keys(e).length) return;
  busy.value = true;
  const result = await adminSend<Contact>('/v1/admin/support-contact', 'PUT', { heading: f.heading, message: f.message, email: f.email, url: f.url, hours: f.hours,
    reason: f.reason, expected_version: loaded.value?.version ?? 0 });
  busy.value = false;
  if (!result.ok) { errors.value = { reason: result.code === 'support_contact_conflict' ? 'The contact details changed in the meantime. Reload and review them.' : describeError(result.code) }; return; }
  toast('Support contact saved. Aryuki Account shows it within a minute.');
  await load();
}
onMounted(load);
</script>

<template>
  <PageHeader title="Support contact" description="Shown to people whose account or App access is on hold, on the Aryuki Account sign-in and App access pages." />
  <p v-if="failed" class="callout" data-tone="danger" role="alert">{{ failed }}</p>
  <div v-else class="split-2">
    <section class="panel"><div class="panel-body stack">
      <UiField label="Heading" required :error="errors.heading" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.heading" class="input" maxlength="80" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      <UiField label="Message" hint="One or two sentences. Example: “Write to us with your username and we’ll review your account within one working day.”" required :error="errors.message" v-slot="{ id, describedby, invalid }"><textarea :id="id" v-model="form.message" class="textarea" rows="3" maxlength="500" :aria-describedby="describedby" :aria-invalid="invalid" /></UiField>
      <UiField label="Email" optional :error="errors.email" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.email" class="input" type="email" maxlength="254" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      <UiField label="Help link" hint="A contact form or help page (https)." optional :error="errors.url" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.url" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      <UiField label="Hours" hint="For example “Weekdays 10:00–18:00 (UTC+8)”." optional v-slot="{ id }"><input :id="id" v-model="form.hours" class="input" maxlength="120"></UiField>
      <UiField label="Audit reason" required :error="errors.reason" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.reason" data-suggest="Support contact details updated" class="input" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      <div class="row-between"><span class="subtle-text">{{ loaded?.updated_at ? 'Last saved ' + dateTime(loaded.updated_at) : 'Not set yet: a generic message is shown.' }}</span>
        <button type="button" class="btn btn-primary" :disabled="busy" @click="save"><span v-if="busy" class="spinner" aria-hidden="true" />Save contact</button></div>
    </div></section>
    <section class="panel" aria-label="Preview"><div class="panel-head"><div><h2>Preview</h2><p>As people see it in Aryuki Account</p></div></div>
      <div class="panel-body"><div class="subtle-box stack-sm">
        <strong class="row"><LifeBuoy :size="16" aria-hidden="true" />{{ preview.heading }}</strong>
        <span>{{ preview.message || 'Your message appears here.' }}</span>
        <a v-if="preview.email" :href="'mailto:' + preview.email" class="row"><Mail :size="14" aria-hidden="true" />{{ preview.email }}</a>
        <a v-if="preview.url" :href="preview.url" target="_blank" rel="noopener" class="row"><ExternalLink :size="14" aria-hidden="true" />Get help</a>
        <span v-if="preview.hours" class="subtle-text">{{ preview.hours }}</span>
      </div></div></section>
  </div>
</template>
