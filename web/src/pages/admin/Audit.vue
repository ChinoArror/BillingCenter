<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ScrollText, Search } from '@lucide/vue';
import { adminGet, describeError } from '../../lib/admin-api';
import { dateTime } from '../../lib/format';
import { personName, resolvePeople } from '../../lib/people';
import PageHeader from '../../components/ui/PageHeader.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import UiSelect from '../../components/ui/UiSelect.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import CopyText from '../../components/ui/CopyText.vue';

type Entry = { id: string; actor: string; action: string; subject: string | null; target: string | null; reason: string | null; recorded_at: number };
const items = ref<Entry[]>([]);
const next = ref<number | null>(null);
const loading = ref(false);
const error = ref('');
const loaded = ref(false);
const query = ref('');
const area = ref('');
const range = ref<'all' | '1' | '7' | '30'>('all');
const selected = ref<Entry | null>(null);
const areas = computed(() => [{ value: '', label: 'All actions' }, ...[...new Set(items.value.map(item => item.action.split('.')[0]))].sort().map(value => ({ value, label: value.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) }))]);
const rows = computed(() => {
  const q = query.value.trim().toLowerCase();
  const since = range.value === 'all' ? 0 : Date.now() / 1000 - Number(range.value) * 86400;
  return items.value.filter(item => item.recorded_at >= since && (!area.value || item.action.startsWith(area.value + '.') || item.action === area.value)
    && (!q || [item.action, item.reason, item.target, personName(item.actor), personName(item.subject)].some(v => v?.toLowerCase().includes(q))));
});
async function load(more = false) {
  loading.value = true; error.value = '';
  const result = await adminGet<{ items: Entry[]; next_before: number | null }>('/v1/admin/audit' + (more && next.value ? '?before=' + next.value : ''));
  loading.value = false; loaded.value = true;
  if (!result.ok) { error.value = describeError(result.code); return; }
  items.value = more ? [...items.value, ...result.data.items] : result.data.items;
  next.value = result.data.next_before;
  resolvePeople(result.data.items.flatMap(item => [item.actor, item.subject]));
}
const actionText = (action: string) => action.replace(/^access\./, 'permission ').replace(/[._]/g, ' ').replace(/^./, c => c.toUpperCase());
const ranges: Array<[typeof range.value, string]> = [['all', 'All loaded'], ['1', '24 h'], ['7', '7 days'], ['30', '30 days']];
onMounted(() => load());
</script>

<template>
  <PageHeader title="Audit log" description="Every administrative change in Billing: who did it, to whom, when and why. Entries can’t be edited or deleted." />
  <div class="toolbar">
    <label class="search"><span class="sr-only">Search the audit log</span><Search :size="16" aria-hidden="true" /><input v-model="query" class="input" type="search" placeholder="Search person, action or reason"></label>
    <div style="width:12rem"><UiSelect v-model="area" :options="areas" label="Action type" /></div>
    <div class="segmented" role="group" aria-label="Time range"><button v-for="[value, text] in ranges" :key="value" type="button" :aria-pressed="range === value" @click="range = value">{{ text }}</button></div>
  </div>
  <p v-if="error" class="callout" data-tone="danger" role="alert">{{ error }} <button class="link-button" type="button" @click="load()">Try again</button></p>
  <div v-else-if="!loaded" class="stack-sm"><span v-for="n in 5" :key="n" class="skeleton" style="height:40px" /></div>
  <EmptyState v-else-if="!items.length" :icon="ScrollText" title="No administrative actions yet" description="Gifts, refunds, price changes and permission changes are recorded here." />
  <EmptyState v-else-if="!rows.length" title="No entries match" description="Search applies to loaded entries. Load older entries to search further back." />
  <div v-else class="table-wrap"><table class="table"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Subject</th><th>Reason</th></tr></thead>
    <tbody><tr v-for="item in rows" :key="item.id"><td class="nowrap subtle-text">{{ dateTime(item.recorded_at) }}</td><td>{{ personName(item.actor) }}</td>
      <td><button type="button" class="row-button" @click="selected = item"><span>{{ actionText(item.action) }}</span><span v-if="item.target" class="subtle-text mono" style="font-size:11px">{{ item.target }}</span></button></td>
      <td>{{ item.subject ? personName(item.subject) : '—' }}</td><td class="truncate" style="max-width:20rem" :title="item.reason ?? ''">{{ item.reason ?? '—' }}</td></tr></tbody></table>
    <div class="table-foot"><span>{{ rows.length }} of {{ items.length }} loaded entries</span><button v-if="next" type="button" class="btn btn-secondary btn-sm" :disabled="loading" @click="load(true)">{{ loading ? 'Loading…' : 'Load older entries' }}</button></div></div>
  <UiDrawer :open="!!selected" :title="selected ? actionText(selected.action) : ''" description="Audit entry" @close="selected = null">
    <div v-if="selected" class="subtle-box">
      <div class="kv-row"><span>When</span><span>{{ dateTime(selected.recorded_at) }}</span></div>
      <div class="kv-row"><span>Who</span><span>{{ personName(selected.actor) }}</span></div>
      <div class="kv-row"><span>Action code</span><code class="code-inline">{{ selected.action }}</code></div>
      <div class="kv-row"><span>Subject</span><span>{{ selected.subject ? personName(selected.subject) : '—' }}</span></div>
      <div class="kv-row"><span>Target</span><span>{{ selected.target ?? '—' }}</span></div>
      <div class="kv-row"><span>Reason</span><span style="text-align:right">{{ selected.reason ?? '—' }}</span></div>
      <div class="kv-row"><span>Entry ID</span><CopyText :value="selected.id" label="Copy entry ID" /></div>
    </div>
  </UiDrawer>
</template>
