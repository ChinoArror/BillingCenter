<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useId } from 'vue';
import { Bell, CheckCheck } from '@lucide/vue';
import type { NotificationsResponse } from '../lib/api-types';
import { parseNotificationsResponse } from '../lib/billing-api';
import { relative } from '../lib/format';
import { anchor } from '../lib/position';
import { toast } from '../lib/toast';

// Header bell: unread count and the latest unread notices in an anchored popover; the full inbox has its own page.
const props = withDefaults(defineProps<{ admin?: boolean; inboxHref: string; settingsHref?: string }>(), { admin: false });
const id = useId();
const data = ref<NotificationsResponse>();
const error = ref('');
const busy = ref(false);
const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const unread = computed(() => data.value?.unread_count ?? 0);
let timer = 0; let release: (() => void) | null = null; let controller: AbortController | undefined;

async function load() {
  if (document.hidden || controller) return;
  controller = new AbortController();
  try {
    const query = new URLSearchParams({ summary: '1', operator: props.admin ? '1' : '0' });
    const response = await fetch('/v1/me/notifications?' + query, { credentials: 'same-origin', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7000)]) });
    if (!response.ok) throw new Error();
    const parsed = parseNotificationsResponse(await response.json());
    if (!parsed) throw new Error();
    data.value = parsed; error.value = '';
  } catch { error.value = 'Notifications are unavailable right now.'; }
  finally { controller = undefined; }
}
async function markAll() {
  if (busy.value) return;
  busy.value = true;
  try {
    const response = await fetch('/v1/me/notifications/read' + (props.admin ? '?operator=1' : ''), { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ all: true }) });
    if (!response.ok) throw new Error();
    await load();
    window.dispatchEvent(new Event('aryuki-notifications-changed'));
    toast('All notifications marked as read.');
  } catch { toast('Could not mark notifications as read. Try again.', 'error'); }
  finally { busy.value = false; }
}
async function toggle() {
  if (!panel.value || !trigger.value) return;
  if (panel.value.matches(':popover-open')) { panel.value.hidePopover(); return; }
  void load();
  panel.value.showPopover();
  await nextTick();
  release = anchor(panel.value, trigger.value, { align: 'end', maxHeight: 520 });
}
function onToggle(event: Event) { if ((event as ToggleEvent).newState === 'closed') { release?.(); release = null; } }
onMounted(() => { void load(); timer = window.setInterval(load, 60000); document.addEventListener('visibilitychange', load); window.addEventListener('aryuki-notifications-changed', load); });
onUnmounted(() => { window.clearInterval(timer); release?.(); controller?.abort(); document.removeEventListener('visibilitychange', load); window.removeEventListener('aryuki-notifications-changed', load); });
</script>

<template>
  <span class="tip" data-place="bottom">
    <button ref="trigger" type="button" class="btn btn-icon bell" :aria-label="unread ? `Notifications, ${unread} unread` : 'Notifications'" aria-haspopup="dialog" :aria-controls="id" @click="toggle">
      <Bell :size="19" aria-hidden="true" />
      <span v-if="unread" class="bell-count" aria-hidden="true">{{ unread > 99 ? '99+' : unread }}</span>
    </button>
    <span class="tip-bubble" aria-hidden="true">Notifications</span>
  </span>
  <section :id="id" ref="panel" popover="auto" class="popover" style="width:380px;padding:0" aria-label="Notifications" @toggle="onToggle">
    <header class="row-between" style="padding:12px 16px;border-bottom:1px solid var(--divider)">
      <strong>Notifications</strong>
      <span v-if="unread" class="badge" data-tone="accent">{{ unread }} unread</span>
    </header>
    <p v-if="error" class="listbox-status">{{ error }}</p>
    <p v-else-if="!data" class="listbox-status"><span class="spinner" aria-hidden="true" /> Loading…</p>
    <p v-else-if="!data.items.length" class="listbox-status" style="padding:24px 16px">You’re all caught up. New notices about payments, usage and Apps will appear here.</p>
    <ul v-else style="list-style:none;margin:0;padding:4px;max-height:340px;overflow:auto">
      <li v-for="item in data.items.slice(0, 8)" :key="item.id" style="padding:10px 12px;border-radius:8px" :style="item.read ? '' : 'background:var(--accent-soft)'">
        <div class="row-between" style="flex-wrap:nowrap"><strong class="truncate" style="font-size:var(--text-md)">{{ item.title }}</strong><small class="subtle-text nowrap">{{ relative(item.created_at) }}</small></div>
        <p class="subtle-text" style="margin-top:2px">{{ item.body }}</p>
      </li>
    </ul>
    <footer class="row-between" style="padding:8px 12px;border-top:1px solid var(--divider);background:var(--surface-2);border-radius:0 0 14px 14px">
      <button v-if="unread" type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="markAll"><CheckCheck :size="15" aria-hidden="true" />Mark all as read</button><span v-else />
      <span class="row"><a v-if="settingsHref" class="btn btn-ghost btn-sm" :href="settingsHref">Settings</a><a class="btn btn-secondary btn-sm" :href="inboxHref">Open inbox</a></span>
    </footer>
  </section>
</template>
