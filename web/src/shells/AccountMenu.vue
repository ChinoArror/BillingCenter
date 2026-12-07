<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useId } from 'vue';
import { Check, LayoutDashboard, LogOut, Monitor, Moon, Plus, ShieldCheck, Store, Sun, Users } from '@lucide/vue';
import { accountOrigin, identity, isOwner } from '../lib/session';
import { initials } from '../lib/format';
import { anchor } from '../lib/position';
import type { ThemeMode } from '../lib/theme';

// Account switcher. The account list comes from AuthCenter (origin-restricted, credentialed). Switching, adding and
// signing out are top-level navigations to AuthCenter with short-lived tokens; Billing then signs in again with the
// active account through /auth/account-changed, so no identity is ever taken from this page.
const props = defineProps<{ theme: ThemeMode; signingOut?: boolean }>();
const emit = defineEmits<{ signOut: []; setTheme: [theme: ThemeMode] }>();
const id = useId();
type Account = { account_id: string; name: string; username: string; email: string | null; avatar_url: string | null; active: boolean; switch_token: string; sign_out_token: string };
const profile = ref<{ username: string; display_name: string; avatar_url: string | null }>();
const accounts = ref<Account[]>([]);
const signOutAllToken = ref<string | null>(null);
const leaving = ref(false);
const failed = ref(new Set<string>());
const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const admin = computed(() => identity.value?.principal_kind === 'admin');
const uuid = computed(() => identity.value?.user_uuid ?? '');
const active = computed(() => accounts.value.find(a => a.active));
const others = computed(() => accounts.value.filter(a => !a.active));
const label = computed(() => profile.value?.display_name || active.value?.name || profile.value?.username || (uuid.value === 'admin' ? 'Platform Owner' : 'Your account'));
const email = computed(() => active.value?.email || profile.value?.username || '');
const role = computed(() => isOwner.value ? 'Platform Owner' : admin.value ? 'Billing administrator' : 'Personal account');
const avatarSrc = computed(() => profile.value?.avatar_url ?? active.value?.avatar_url ?? null);
const authRoot = computed(() => accountOrigin.value);
let release: (() => void) | null = null;
let updated = 0;
let cancelled = false;

async function load(force = false) {
  if (document.hidden || (!force && Date.now() - updated < 30000)) return;
  updated = Date.now();
  const timeout = AbortSignal.timeout(7000);
  const [me, list] = await Promise.allSettled([
    fetch('/v1/me/profile', { credentials: 'same-origin', signal: timeout }),
    uuid.value === 'admin' ? Promise.reject(new Error('owner')) : fetch(authRoot.value + '/api/accounts', { credentials: 'include', signal: timeout }),
  ]);
  if (cancelled) return;
  if (me.status === 'fulfilled' && me.value.ok) {
    const value = await me.value.json().catch(() => null);
    if (value && typeof value.username === 'string') profile.value = { username: value.username, display_name: value.display_name, avatar_url: value.avatar_url === '/v1/me/avatar' ? value.avatar_url + '?v=' + updated : null };
  }
  if (list.status === 'fulfilled' && list.value.ok) {
    const value = await list.value.json().catch(() => null);
    if (Array.isArray(value?.accounts)) { accounts.value = value.accounts; signOutAllToken.value = value.sign_out_all_token ?? null; }
  }
}
async function toggle() {
  if (!panel.value || !trigger.value) return;
  if (panel.value.matches(':popover-open')) { panel.value.hidePopover(); return; }
  void load();
  panel.value.showPopover();
  await nextTick();
  release = anchor(panel.value, trigger.value, { align: 'end', maxHeight: 640 });
  panel.value.querySelector<HTMLElement>('a, button')?.focus();
}
function onToggle(event: Event) { if ((event as ToggleEvent).newState === 'closed') { release?.(); release = null; } }
const back = (path: string) => window.location.origin + path;
function go(url: string) { leaving.value = true; window.location.assign(url); }
function switchTo(account: Account) { go(authRoot.value + '/accounts/switch?' + new URLSearchParams({ account_id: account.account_id, token: account.switch_token, return_to: back('/auth/account-changed') })); }
async function endBillingSession() { await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null); }
async function signOutThis() {
  if (!active.value) { emit('signOut'); return; }
  leaving.value = true;
  await endBillingSession();
  go(authRoot.value + '/accounts/sign-out?' + new URLSearchParams({ account_id: active.value.account_id, token: active.value.sign_out_token, return_to: back(others.value.length ? '/auth/account-changed' : '/') }));
}
async function signOutAll() {
  if (!signOutAllToken.value) { emit('signOut'); return; }
  leaving.value = true;
  await endBillingSession();
  go(authRoot.value + '/accounts/sign-out-all?' + new URLSearchParams({ token: signOutAllToken.value, return_to: back('/') }));
}
const onFocus = () => void load();
onMounted(() => { void load(true); window.addEventListener('focus', onFocus); });
onUnmounted(() => { cancelled = true; release?.(); window.removeEventListener('focus', onFocus); });
const themes: Array<[ThemeMode, string, typeof Sun]> = [['light', 'Light', Sun], ['dark', 'Dark', Moon]];
</script>

<template>
  <span class="tip" data-place="bottom">
    <button ref="trigger" class="account-trigger" type="button" aria-haspopup="menu" :aria-controls="id" @click="toggle">
      <span class="sr-only">Account menu for {{ label }}</span>
      <span class="avatar" aria-hidden="true"><img v-if="avatarSrc && !failed.has('me')" :src="avatarSrc" alt="" @error="failed.add('me')"><template v-else>{{ initials(label) }}</template></span>
    </button>
    <span class="tip-bubble" aria-hidden="true">Account</span>
  </span>
  <section :id="id" ref="panel" popover="auto" class="popover" style="width:340px" aria-label="Account menu" @toggle="onToggle">
    <div class="stack-sm" style="padding:12px 12px 14px;justify-items:center;text-align:center">
      <span class="avatar avatar-lg"><img v-if="avatarSrc && !failed.has('me')" :src="avatarSrc" alt="" @error="failed.add('me')"><template v-else>{{ initials(label) }}</template></span>
      <div><strong>{{ label }}</strong><div class="subtle-text">{{ email }}</div><div class="subtle-text">{{ role }}</div></div>
      <a class="btn btn-secondary btn-sm" :href="authRoot + (uuid === 'admin' ? '/dash?tab=my-security' : '/user')">Manage your Aryuki account</a>
    </div>
    <template v-if="uuid !== 'admin'">
      <div class="menu-sep" />
      <p class="menu-label">Accounts on this browser</p>
      <button v-for="account in others" :key="account.account_id" type="button" class="menu-item" :disabled="leaving" @click="switchTo(account)">
        <span class="avatar" style="width:28px;height:28px;font-size:11px"><img v-if="account.avatar_url && !failed.has(account.account_id)" :src="account.avatar_url" alt="" @error="failed.add(account.account_id)"><template v-else>{{ initials(account.name) }}</template></span>
        <span class="option-copy"><span class="truncate">{{ account.name }}</span><small>{{ account.email || account.username }}</small></span>
        <span class="sr-only">Switch to this account</span>
      </button>
      <div v-if="active" class="menu-item" aria-current="true" style="cursor:default">
        <span class="avatar" style="width:28px;height:28px;font-size:11px"><img v-if="avatarSrc && !failed.has('me')" :src="avatarSrc" alt="" @error="failed.add('me')"><template v-else>{{ initials(label) }}</template></span>
        <span class="option-copy"><span class="truncate">{{ active.name }}</span><small>{{ active.email || active.username }}</small></span>
        <span class="badge" data-tone="success"><Check :size="12" aria-hidden="true" />Active</span>
      </div>
      <a class="menu-item" href="/auth/add-account"><Plus :size="17" aria-hidden="true" />Add another account</a>
      <a v-if="accounts.length > 1" class="menu-item" href="/auth/switch-account"><Users :size="17" aria-hidden="true" />Choose an account</a>
    </template>
    <div class="menu-sep" />
    <a class="menu-item" :href="admin ? '/dash' : '/user'"><LayoutDashboard :size="17" aria-hidden="true" />{{ admin ? 'Billing administration' : 'Your Billing' }}</a>
    <a class="menu-item" href="/store"><Store :size="17" aria-hidden="true" />Store</a>
    <a class="menu-item" :href="authRoot + (uuid === 'admin' ? '/dash?tab=my-security' : '/user/0/security')"><ShieldCheck :size="17" aria-hidden="true" />Security and sign-in</a>
    <div class="menu-sep" />
    <div class="row-between" style="padding:4px 12px">
      <span class="subtle-text" style="display:inline-flex;gap:6px;align-items:center"><Monitor :size="15" aria-hidden="true" />Appearance</span>
      <div class="segmented" role="group" aria-label="Appearance">
        <button v-for="[mode, text, icon] in themes" :key="mode" type="button" :aria-pressed="theme === mode" @click="emit('setTheme', mode)"><component :is="icon" :size="14" aria-hidden="true" style="display:inline;vertical-align:-2px" /> {{ text }}</button>
      </div>
    </div>
    <div class="menu-sep" />
    <button type="button" class="menu-item" :disabled="signingOut || leaving" @click="signOutThis"><LogOut :size="17" aria-hidden="true" />{{ others.length ? 'Sign out of this account' : 'Sign out' }}</button>
    <button v-if="others.length" type="button" class="menu-item" data-tone="danger" :disabled="signingOut || leaving" @click="signOutAll"><LogOut :size="17" aria-hidden="true" />Sign out of all accounts</button>
  </section>
</template>
