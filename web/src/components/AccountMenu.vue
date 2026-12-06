<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useId } from 'vue';
import { LogOut, UserRound } from '@lucide/vue';
import ThemeToggle from './ThemeToggle.vue';

const props=defineProps<{uuid:string;admin:boolean;owner:boolean;signingOut:boolean;theme:'light'|'dark'}>();
const emit=defineEmits<{signOut:[];setTheme:[theme:'light'|'dark']}>();
const id=useId();
const profile=ref<{username:string;display_name:string;avatar_url:string|null}>();
const imageFailed=ref(false);
const label=computed(()=>profile.value?.display_name || profile.value?.username || (props.admin?'Admin':''));
const initials=computed(()=>{
  const words=label.value.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  return [words[0],words.length>1?words.at(-1):null].filter(Boolean)
    .map(word=>Array.from(word!)[0].toLocaleUpperCase()).join('');
});
const authRoot='https://accounts.aryuki.com';
let cancelled=false;
let updated=0;
async function load() {
  if(document.hidden || Date.now()-updated<60000) return;
  updated=Date.now();
  try {
    const response=await fetch('/v1/me/profile',{credentials:'same-origin',signal:AbortSignal.timeout(7000)});
    if (!response.ok || cancelled) {profile.value=undefined;return;}
    const value=await response.json();
    if (cancelled || typeof value.username!=='string' || typeof value.display_name!=='string') return;
    profile.value={username:value.username,display_name:value.display_name,avatar_url:value.avatar_url==='/v1/me/avatar'?value.avatar_url+'?v='+updated:null};
    imageFailed.value=false;
  } catch {profile.value=undefined;}
}
onMounted(()=>{void load();window.addEventListener('focus',load);});
onUnmounted(()=>{cancelled=true;window.removeEventListener('focus',load);});
</script>

<template>
  <button class="ui-icon-button account-avatar" type="button" :aria-label="label?'Account menu, '+label:'Account menu'"
    :popovertarget="id" @click="load">
    <img v-if="profile?.avatar_url && !imageFailed" :src="profile.avatar_url" alt="" width="42" height="42" @error="imageFailed=true" />
    <span v-else-if="initials" aria-hidden="true">{{ initials }}</span>
    <UserRound v-else :size="20" aria-hidden="true" />
  </button>
  <section :id="id" popover="auto" class="account-popover" aria-label="Aryuki account">
    <div>
      <h2>{{ label || 'Aryuki account' }}</h2>
      <p>{{ owner?'Owner':admin?'Administrator':'Personal account' }}<template v-if="profile?.username && profile.username!==label"> · {{ profile.username }}</template></p>
    </div>
    <nav aria-label="Account actions">
      <a :href="authRoot+(uuid==='admin'?'/dash':'/user/'+encodeURIComponent(uuid))">Manage account</a>
      <a :href="authRoot+(uuid==='admin'?'/admin/security':'/account/security')">Account security</a>
      <a :href="admin?'/dash':'/user'">{{ admin?'Billing administration':'Billing workspace' }}</a>
      <a :href="admin?'/dash/notifications':'/user?view=settings'">Notification settings</a>
    </nav>
    <ThemeToggle :theme="theme" @change="emit('setTheme',$event)" />
    <button type="button" class="ui-button-secondary" :disabled="signingOut" @click="emit('signOut')"><LogOut :size="16" aria-hidden="true"/> Sign out</button>
  </section>
</template>

<style scoped>
.account-avatar { border-radius:50%; overflow:hidden; color:var(--text-primary); background:var(--surface-alt); font-weight:750; }
.account-avatar img { width:100%; height:100%; object-fit:cover; }
nav { display:grid; }
nav a { display:flex; align-items:center; min-height:44px; padding:0 .5rem; margin:0 -.5rem; border-radius:10px; color:var(--text-primary); font-weight:600; text-decoration:none; }
nav a:hover,nav a:focus-visible { background:var(--surface-alt); }
</style>
