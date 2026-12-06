<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useId } from 'vue';
import { Bell, Check, LayoutDashboard, LogOut, Plus, ShieldCheck, UserRound, Users } from '@lucide/vue';
import ThemeToggle from './ThemeToggle.vue';
import { ACCOUNT_LOGIN_URL } from '../lib/billing-api';

// Account switcher. The list comes from Auth Center (origin-restricted, credentialed). Switching, adding and
// signing out are top-level navigations to Auth Center with short-lived tokens; Billing then signs in again
// with the active account through /auth/account-changed, so no identity is ever taken from this page.
const props=defineProps<{uuid:string;admin:boolean;owner:boolean;signingOut:boolean;theme:'light'|'dark'}>();
const emit=defineEmits<{signOut:[];setTheme:[theme:'light'|'dark']}>();
const id=useId();
const authRoot=new URL(ACCOUNT_LOGIN_URL).origin;
type Account={account_id:string;name:string;username:string;email:string|null;avatar_url:string|null;active:boolean;switch_token:string;sign_out_token:string};
const profile=ref<{username:string;display_name:string;avatar_url:string|null}>();
const accounts=ref<Account[]>([]);
const signOutAllToken=ref<string|null>(null);
const leaving=ref(false);
const failedImages=ref(new Set<string>());
const active=computed(()=>accounts.value.find(a=>a.active));
const others=computed(()=>accounts.value.filter(a=>!a.active));
const label=computed(()=>profile.value?.display_name || active.value?.name || profile.value?.username || (props.admin?'Admin':''));
const email=computed(()=>active.value?.email || (profile.value?.username ? profile.value.username : ''));
const role=computed(()=>props.owner?'Owner':props.admin?'Administrator':'Personal account');
function initials(text:string) {
  const words=text.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  return [words[0],words.length>1?words.at(-1):null].filter(Boolean).map(w=>Array.from(w!)[0].toLocaleUpperCase()).join('');
}
const avatarSrc=computed(()=>profile.value?.avatar_url ?? active.value?.avatar_url ?? null);
let cancelled=false;
let updated=0;
async function load(force=false) {
  if(document.hidden || (!force && Date.now()-updated<30000)) return;
  updated=Date.now();
  const timeout=AbortSignal.timeout(7000);
  const [me,list]=await Promise.allSettled([
    fetch('/v1/me/profile',{credentials:'same-origin',signal:timeout}),
    props.admin ? Promise.reject(new Error('admin')) : fetch(authRoot+'/api/accounts',{credentials:'include',signal:timeout}),
  ]);
  if(cancelled) return;
  if(me.status==='fulfilled' && me.value.ok) {
    const value=await me.value.json().catch(()=>null);
    if(value && typeof value.username==='string' && typeof value.display_name==='string') {
      profile.value={username:value.username,display_name:value.display_name,avatar_url:value.avatar_url==='/v1/me/avatar'?value.avatar_url+'?v='+updated:null};
    }
  }
  if(list.status==='fulfilled' && list.value.ok) {
    const value=await list.value.json().catch(()=>null);
    if(Array.isArray(value?.accounts)) { accounts.value=value.accounts; signOutAllToken.value=value.sign_out_all_token ?? null; }
  }
}
const back=(path:string)=>window.location.origin+path;
function go(url:string){ leaving.value=true; window.location.assign(url); }
function switchTo(account:Account) {
  go(authRoot+'/accounts/switch?'+new URLSearchParams({account_id:account.account_id,token:account.switch_token,return_to:back('/auth/account-changed')}));
}
async function endBillingSession() {
  await fetch('/auth/logout',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:'{}'}).catch(()=>null);
}
async function signOutThis() {
  if(!active.value) { emit('signOut'); return; }
  leaving.value=true;
  await endBillingSession();
  go(authRoot+'/accounts/sign-out?'+new URLSearchParams({account_id:active.value.account_id,token:active.value.sign_out_token,
    return_to:back(others.value.length?'/auth/account-changed':'/')}));
}
async function signOutAll() {
  if(!signOutAllToken.value) { emit('signOut'); return; }
  leaving.value=true;
  await endBillingSession();
  go(authRoot+'/accounts/sign-out-all?'+new URLSearchParams({token:signOutAllToken.value,return_to:back('/')}));
}
const onFocus=()=>void load();
onMounted(()=>{void load(true);window.addEventListener('focus',onFocus);});
onUnmounted(()=>{cancelled=true;window.removeEventListener('focus',onFocus);});
</script>

<template>
  <button class="ui-icon-button account-avatar" type="button" :aria-label="label?'Account menu, '+label:'Account menu'"
    :popovertarget="id" @click="load()">
    <img v-if="avatarSrc && !failedImages.has('me')" :src="avatarSrc" alt="" width="40" height="40" @error="failedImages.add('me')" />
    <span v-else-if="initials(label)" aria-hidden="true">{{ initials(label) }}</span>
    <UserRound v-else :size="20" aria-hidden="true" />
  </button>
  <section :id="id" popover="auto" class="menu-popover" aria-label="Aryuki accounts">
    <div class="account-hero">
      <span class="avatar">
        <img v-if="avatarSrc && !failedImages.has('me')" :src="avatarSrc" alt="" @error="failedImages.add('me')" />
        <template v-else>{{ initials(label) || '?' }}</template>
      </span>
      <h2>{{ label || 'Aryuki account' }}</h2>
      <p v-if="email">{{ email }}</p>
      <p>{{ role }}</p>
      <a class="ui-button-secondary" style="margin-block-start:8px" :href="authRoot+(uuid==='admin'?'/dash':'/account/security')">Manage your Aryuki account</a>
    </div>

    <div v-if="!admin" class="menu-section" aria-label="Accounts on this device">
      <p class="menu-label">Accounts</p>
      <button v-for="account in others" :key="account.account_id" type="button" class="menu-item account-row" :disabled="leaving"
        @click="switchTo(account)">
        <span class="avatar">
          <img v-if="account.avatar_url && !failedImages.has(account.account_id)" :src="account.avatar_url" alt="" @error="failedImages.add(account.account_id)" />
          <template v-else>{{ initials(account.name) }}</template>
        </span>
        <span class="account-row-copy"><strong>{{ account.name }}</strong><span>{{ account.email || account.username }}</span></span>
        <span class="visually-hidden">Switch to this account</span>
      </button>
      <div v-if="active" class="menu-item account-row" aria-current="true" style="cursor:default">
        <span class="avatar">
          <img v-if="avatarSrc && !failedImages.has('me')" :src="avatarSrc" alt="" @error="failedImages.add('me')" />
          <template v-else>{{ initials(label) }}</template>
        </span>
        <span class="account-row-copy"><strong>{{ active.name }}</strong><span>{{ active.email || active.username }}</span></span>
        <span class="active-badge"><Check :size="12" aria-hidden="true" /> Active</span>
      </div>
      <a class="menu-item" href="/auth/add-account"><Plus :size="18" aria-hidden="true" /> Add another account</a>
      <a v-if="accounts.length>1" class="menu-item" href="/auth/switch-account"><Users :size="18" aria-hidden="true" /> Choose an account</a>
    </div>

    <nav class="menu-section" aria-label="Billing">
      <a class="menu-item" :href="admin?'/dash':'/user'"><LayoutDashboard :size="18" aria-hidden="true" /> {{ admin?'Billing administration':'Billing workspace' }}</a>
      <a class="menu-item" :href="authRoot+(uuid==='admin'?'/admin/security':'/account/security')"><ShieldCheck :size="18" aria-hidden="true" /> Account security</a>
      <a class="menu-item" :href="admin?'/dash/notifications':'/user?view=settings'"><Bell :size="18" aria-hidden="true" /> Notification settings</a>
    </nav>

    <div class="menu-section">
      <ThemeToggle :theme="theme" @change="emit('setTheme',$event)" />
    </div>

    <div class="menu-section">
      <button type="button" class="menu-item" :disabled="signingOut || leaving" @click="signOutThis">
        <LogOut :size="18" aria-hidden="true" /> {{ others.length ? 'Sign out of this account' : 'Sign out' }}
      </button>
      <button v-if="others.length" type="button" class="menu-item menu-item--danger" :disabled="signingOut || leaving" @click="signOutAll">
        <LogOut :size="18" aria-hidden="true" /> Sign out of all accounts
      </button>
    </div>
  </section>
</template>

<style scoped>
.account-avatar { border-radius:50%; overflow:hidden; color:var(--text-primary); background:var(--surface-alt); font-weight:750; }
.account-avatar img { width:100%; height:100%; object-fit:cover; }
.account-hero .ui-button-secondary { border-radius: var(--radius-pill); }
</style>
