<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { Check, Info } from '@lucide/vue';
import { useResource } from '../../lib/resource';
import { accountOrigin } from '../../lib/session';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';

defineProps<{ base: string; uuid: string }>();
type Prefs = { preferences: { usage_email: boolean; app_release_email: boolean } };
const prefs = useResource<Prefs>(() => '/v1/me/notification-preferences');
const values = ref({ usage_email: false, app_release_email: false });
const saving = ref<'' | keyof typeof values.value>('');
const saved = ref<'' | keyof typeof values.value>('');
const rows: Array<{ key: keyof typeof values.value; title: string; hint: string }> = [
  { key: 'usage_email', title: 'Usage and storage alerts', hint: 'Email me when an App’s usage or storage is close to its limit.' },
  { key: 'app_release_email', title: 'App announcements', hint: 'Email me about new versions and features of Apps I use.' },
];
async function save(key: keyof typeof values.value, value: boolean) {
  if (saving.value) return;
  const previous = values.value[key];
  values.value = { ...values.value, [key]: value };
  saving.value = key; saved.value = '';
  try {
    const response = await fetch('/v1/me/notification-preferences', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(values.value) });
    if (!response.ok) throw new Error();
    const body = await response.json();
    values.value = { usage_email: Boolean(body.preferences?.usage_email), app_release_email: Boolean(body.preferences?.app_release_email) };
    saved.value = key;
    toast(value ? 'Email alerts turned on.' : 'Email alerts turned off.');
  } catch {
    values.value = { ...values.value, [key]: previous };
    toast('Couldn’t save this setting. It has been changed back. Check your connection and try again.', 'error');
  } finally { saving.value = ''; }
}
onMounted(async () => { await prefs.load(); if (prefs.data.value) values.value = { usage_email: prefs.data.value.preferences.usage_email, app_release_email: prefs.data.value.preferences.app_release_email }; });
</script>

<template>
  <PageHeader title="Settings" description="Choose which optional emails you receive. Changes save as soon as you switch them." />
  <StateView :state="prefs.state.value" :error="prefs.error.value" :has-data="!!prefs.data.value" label="settings" @retry="prefs.load">
    <section class="panel">
      <div class="panel-head"><div><h2>Email notifications</h2><p>Sent to the email address of your Aryuki account.</p></div></div>
      <div class="panel-body" style="padding-top:0;padding-bottom:0">
        <label v-for="row in rows" :key="row.key" class="switch-row">
          <span class="switch-row-copy"><strong>{{ row.title }}</strong><span>{{ row.hint }}</span></span>
          <span class="row" style="flex-wrap:nowrap">
            <span class="switch-state" aria-live="polite"><template v-if="saving === row.key"><span class="spinner" style="width:12px;height:12px" aria-hidden="true" />Saving…</template><template v-else-if="saved === row.key"><Check :size="13" aria-hidden="true" />Saved</template></span>
            <input type="checkbox" role="switch" class="switch" :checked="values[row.key]" :disabled="!!saving" :aria-busy="saving === row.key" @change="save(row.key, ($event.target as HTMLInputElement).checked)">
          </span>
        </label>
      </div>
      <div class="panel-foot callout" data-tone="neutral" style="border:0;border-top:1px solid var(--divider);border-radius:0 0 14px 14px"><Info :size="16" aria-hidden="true" /><span>Payment receipts and security notices are always sent because they concern your money and account. Manage your email address and sign-in alerts in your <a :href="accountOrigin + '/user/0/notifications'">Aryuki account</a>.</span></div>
    </section>
  </StateView>
</template>
