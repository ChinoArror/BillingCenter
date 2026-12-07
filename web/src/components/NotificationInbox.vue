<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { BellOff, CheckCheck, ExternalLink } from '@lucide/vue';
import type { NotificationItem, NotificationsResponse } from '../lib/api-types';
import { parseNotificationsResponse } from '../lib/billing-api';
import { dateTime, relative } from '../lib/format';
import { useResource } from '../lib/resource';
import { toast } from '../lib/toast';
import StateView from './ui/StateView.vue';
import EmptyState from './ui/EmptyState.vue';
import UiModal from './ui/UiModal.vue';

// Full inbox shared by the personal workspace and the administration console.
const props = withDefaults(defineProps<{ admin?: boolean; settingsHref?: string }>(), { admin: false });
const resource = useResource<NotificationsResponse>(() => '/v1/me/notifications?' + new URLSearchParams({ summary: '0', operator: props.admin ? '1' : '0' }),
  { transform: body => parseNotificationsResponse(body) ?? { items: [], unread_count: 0 } });
const filter = ref<'all' | 'unread' | string>('all');
const busy = ref(false);
const selected = ref<NotificationItem | null>(null);
const categories = computed(() => [...new Set((resource.data.value?.items ?? []).map(item => item.category))]);
const labels: Record<string, string> = { billing: 'Payments', usage: 'Usage', storage: 'Storage', app_updates: 'App updates', system: 'System', security: 'Security', other: 'Other' };
const items = computed(() => (resource.data.value?.items ?? []).filter(item => filter.value === 'all' || (filter.value === 'unread' ? !item.read : item.category === filter.value)));

async function mark(id?: string) {
  if (busy.value) return;
  busy.value = true;
  try {
    const response = await fetch('/v1/me/notifications/read' + (props.admin ? '?operator=1' : ''), { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(id ? { id } : { all: true }) });
    if (!response.ok) throw new Error();
    if (selected.value && (!id || selected.value.id === id)) selected.value = { ...selected.value, read: true };
    await resource.load();
    window.dispatchEvent(new Event('aryuki-notifications-changed'));
    toast(id ? 'Marked as read.' : 'All notifications marked as read.');
  } catch { toast('Could not update notifications. Try again.', 'error'); }
  finally { busy.value = false; }
}
function open(item: NotificationItem) { selected.value = item; if (!item.read) void mark(item.id); }
onMounted(resource.load);
</script>

<template>
  <section class="stack">
    <div class="row-between">
      <div class="segmented" role="group" aria-label="Filter notifications">
        <button type="button" :aria-pressed="filter === 'all'" @click="filter = 'all'">All</button>
        <button type="button" :aria-pressed="filter === 'unread'" @click="filter = 'unread'">Unread<template v-if="resource.data.value?.unread_count"> ({{ resource.data.value.unread_count }})</template></button>
        <button v-for="category in categories" :key="category" type="button" :aria-pressed="filter === category" @click="filter = category">{{ labels[category] ?? category }}</button>
      </div>
      <div class="row">
        <a v-if="settingsHref" class="btn btn-ghost btn-sm" :href="settingsHref">Email settings</a>
        <button v-if="resource.data.value?.unread_count" type="button" class="btn btn-secondary btn-sm" :disabled="busy" @click="mark()"><CheckCheck :size="15" aria-hidden="true" />Mark all as read</button>
      </div>
    </div>
    <StateView :state="resource.state.value" :error="resource.error.value" :has-data="!!resource.data.value" label="inbox" @retry="resource.load">
      <EmptyState v-if="!resource.data.value?.items.length" :icon="BellOff" title="No notifications yet" description="Payment receipts, usage and storage alerts, and App announcements will appear here." />
      <EmptyState v-else-if="!items.length" title="Nothing in this view" description="Try another filter." />
      <div v-else class="list">
        <button v-for="item in items" :key="item.id" type="button" class="list-row" @click="open(item)">
          <span v-if="!item.read" class="unread-dot" aria-label="Unread" /><span v-else style="width:8px" />
          <span class="list-row-main"><span class="truncate">{{ item.title }}</span><span class="truncate">{{ item.body }}</span></span>
          <span class="list-row-side"><span v-if="item.important" class="badge" data-tone="warning">Important</span><span class="badge">{{ labels[item.category] ?? item.category }}</span><time class="subtle-text nowrap" :datetime="item.created_at ?? undefined">{{ relative(item.created_at) }}</time></span>
        </button>
      </div>
    </StateView>
    <UiModal :open="!!selected" :title="selected?.title ?? 'Notification'" @close="selected = null">
      <template v-if="selected">
        <div class="row"><span class="badge">{{ labels[selected.category] ?? selected.category }}</span><span v-if="selected.important" class="badge" data-tone="warning">Important</span><span class="subtle-text">{{ dateTime(selected.created_at) }}</span></div>
        <p style="white-space:pre-line">{{ selected.body || 'No further details.' }}</p>
      </template>
      <template #footer>
        <a v-if="selected?.action_url" class="btn btn-primary" :href="selected.action_url">Open related page <ExternalLink :size="14" aria-hidden="true" /></a>
        <button type="button" class="btn btn-secondary" @click="selected = null">Close</button>
      </template>
    </UiModal>
  </section>
</template>
