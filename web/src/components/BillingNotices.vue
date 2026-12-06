<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useId } from 'vue';
import { Bell, Check } from '@lucide/vue';
import type { NotificationsResponse } from '../lib/api-types';
import { formatDateTime, parseNotificationsResponse } from '../lib/billing-api';

const props=withDefaults(defineProps<{admin?:boolean;page?:boolean}>(),{admin:false,page:false});
const id=useId();
const data=ref<NotificationsResponse>();
const error=ref('');
const markBusy=ref(false);
const count=computed(()=>data.value?.unread_count??0);
const fullUrl=computed(()=>props.admin?'/dash/notifications':'/user?view=notifications');
const settingsUrl=computed(()=>props.admin?'/dash/notifications':'/user?view=settings');
let timer=0;
let controller:AbortController | undefined;
async function load() {
  if (document.hidden || controller) return;
  controller=new AbortController();
  try {
    const query=new URLSearchParams({summary:props.page?'0':'1',operator:props.admin?'1':'0'});
    const response=await fetch('/v1/me/notifications?'+query,{credentials:'same-origin',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(7000)])});
    if (!response.ok) throw new Error();
    const parsed=parseNotificationsResponse(await response.json());
    if (!parsed) throw new Error();
    data.value=parsed;
    error.value='';
  } catch {error.value='Notifications are unavailable.';}
  finally {controller=undefined;}
}
async function read(id?:string) {
  if(markBusy.value) return;
  markBusy.value=true;
  try{
    const response=await fetch('/v1/me/notifications/read'+(props.admin?'?operator=1':''),{method:'POST',credentials:'same-origin',
      headers:{'content-type':'application/json'},body:JSON.stringify(id?{id}:{all:true})});
    if(!response.ok) throw new Error();
    await load();
    window.dispatchEvent(new Event('aryuki-notifications-changed'));
  } catch { error.value='Could not mark notifications as read.'; }
  finally{markBusy.value=false;}
}
onMounted(()=>{
  void load();
  timer=window.setInterval(load,60000);
  document.addEventListener('visibilitychange',load);
  window.addEventListener('aryuki-notifications-changed',load);
});
onUnmounted(()=>{
  window.clearInterval(timer);
  controller?.abort();
  document.removeEventListener('visibilitychange',load);
  window.removeEventListener('aryuki-notifications-changed',load);
});
</script>

<template>
  <button v-if="!page" class="ui-icon-button notice-button" type="button" :popovertarget="id" @click="load"
    :aria-label="count ? `Notifications, ${count} unread` : 'Notifications'">
    <Bell :size="20" aria-hidden="true" />
    <span v-if="count" class="notice-count" aria-hidden="true">{{ count>99?'99+':count }}</span>
  </button>
  <section :id="id" :popover="page?undefined:'auto'" :class="page?'ui-card section-stack':'menu-popover notice-popover'" aria-label="Notifications">
    <header class="notice-head">
      <h2>Notifications</h2>
      <span v-if="count" class="status-pill status-pill--primary tabular">{{ count }} unread</span>
    </header>
    <p v-if="error" role="status">{{ error }}</p>
    <p v-else-if="!data" role="status">Loading…</p>
    <p v-else-if="!data.items.length">No {{ page?'':'unread ' }}notifications.</p>

    <ul v-if="data?.items.length" class="notice-list">
      <li v-for="item in data.items" :key="item.id">
        <div class="notice-title">
          <div><strong>{{ item.title }}</strong>
            <div class="notice-meta">{{ item.category.replaceAll('_',' ') }} ·
            <time v-if="item.created_at" :datetime="item.created_at">{{ formatDateTime(item.created_at) }}</time>{{ item.important?' · Important':'' }}</div>
          </div>
          <button v-if="!item.read" class="ui-icon-button" type="button" :disabled="markBusy"
            :aria-label="'Mark '+item.title+' as read'" @click="read(item.id)"><Check :size="18" aria-hidden="true"/></button>
        </div>
        <p>{{ item.body }}</p>
      </li>
    </ul>
    <footer class="notice-foot">
      <button v-if="count" type="button" class="ui-button-ghost" :disabled="markBusy" @click="read()"><Check :size="15" aria-hidden="true"/> Mark all as read</button>
      <span class="notice-foot-links">
        <a v-if="!admin" class="text-link" :href="settingsUrl">Settings</a>
        <a v-if="!page" class="text-link" :href="fullUrl">View all</a>
      </span>
    </footer>
  </section>
</template>

<style scoped>
.notice-button { position:relative; }
.notice-count { position:absolute; inset-block-start:-.25rem; inset-inline-end:-.25rem; min-width:1.25rem; border-radius:1rem; padding-inline:.25rem; text-align:center; font-size:.7rem; line-height:1.25rem; font-weight:700; background:var(--danger); color:#181012; }
.notice-popover { padding:0; gap:0; }
.notice-popover > p { margin:0; padding:16px 18px; color:var(--text-secondary); }
.notice-head { display:flex; align-items:center; justify-content:space-between; gap:.5rem; padding:14px 16px 12px; border-block-end:1px solid var(--divider); }
.notice-head h2 { margin:0; font-size:15px; font-weight:650; }
.notice-list { list-style:none; margin:0; padding:4px; max-block-size:min(26rem,60dvh); overflow:auto; }
.notice-list li { padding:10px 12px; border-radius:10px; }
.notice-list li + li { border-block-start:1px solid var(--divider); }
.notice-list li:hover { background:var(--surface-alt); }
.notice-list strong { font-weight:600; }
.notice-list p { margin:.3rem 0 0; color:var(--text-secondary); font-size:13px; }
.notice-title { display:flex; justify-content:space-between; gap:.5rem; }
.notice-meta { color:var(--text-tertiary); font-size:12px; text-transform:capitalize; }
.notice-foot { display:flex; align-items:center; justify-content:space-between; gap:.5rem; padding:8px 12px; border-block-start:1px solid var(--divider); background:var(--surface-alt); }
.notice-foot-links { display:inline-flex; gap:16px; margin-inline-start:auto; }
.notice-foot-links a { display:inline-flex; align-items:center; min-height:36px; }
</style>
