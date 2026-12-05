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
  <section :id="id" :popover="page?undefined:'auto'" :class="page?'ui-card section-stack':'account-popover'">
    <h2>Notifications</h2>
    <p v-if="error" role="status">{{ error }}</p>
    <p v-else-if="!data" role="status">Loading…</p>
    <p v-else-if="!data.items.length">No {{ page?'':'unread ' }}notifications.</p>
    <button v-if="count" type="button" class="ui-button-secondary" :disabled="markBusy" @click="read()">Mark all as read</button>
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
    <div class="notice-links">
      <a v-if="!page" :href="fullUrl">View all notifications</a>
      <a v-if="!admin" :href="settingsUrl">Notification settings</a>
    </div>
  </section>
</template>

<style scoped>
.notice-button { position:relative; }
.notice-count { position:absolute; inset-block-start:-.25rem; inset-inline-end:-.25rem; min-width:1.25rem; border-radius:1rem; padding-inline:.25rem; text-align:center; font-size:.7rem; line-height:1.25rem; font-weight:700; background:var(--danger); color:#181012; }
.notice-list { list-style:none; margin:0; padding:0; }
.notice-list li { border-block-end:1px solid var(--border); padding:.75rem 0; }
.notice-list p { margin:.4rem 0 0; }
.notice-title,.notice-links { display:flex; justify-content:space-between; gap:.5rem; }
.notice-links { flex-wrap:wrap; }
.notice-links a { display:inline-flex; align-items:center; min-height:44px; }
.notice-meta { color:var(--text-secondary); font-size:.8rem; }
</style>
