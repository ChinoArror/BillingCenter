<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue';
import { Lock, WifiOff } from '@lucide/vue';
import { useThemeMode } from './lib/theme';
import { identity, loadSession, loginPath, session, signedOut } from './lib/session';
import { logoutSession } from './lib/billing-api';
import { toast } from './lib/toast';
import AdminShell from './shells/AdminShell.vue';
import UserShell from './shells/UserShell.vue';
import StoreShell from './shells/StoreShell.vue';
import UiToaster from './components/ui/UiToaster.vue';
import UiConfirm from './components/ui/UiConfirm.vue';
import EmptyState from './components/ui/EmptyState.vue';

// Routes (all existing public paths and deep links are kept):
//   /                    landing            /store, /products/:id   store
//   /user/:uuid/:area?   personal workspace /user?view=…            redirect to the signed-in workspace
//   /dash/:area?         administration     /admin/catalog, /admin/storage → /dash/products, /dash/storage
const modules = import.meta.glob('./pages/*/*.vue');
const page = (name: string) => defineAsyncComponent(modules[`./pages/${name}.vue`] as () => Promise<{ default: object }>);
const adminPages: Record<string, ReturnType<typeof page>> = {
  '': page('admin/Overview'), users: page('admin/Users'), 'reset-cards': page('admin/Users'), gifts: page('admin/Gifts'),
  'registration-gifts': page('admin/Gifts'), 'gift-codes': page('admin/Gifts'), orders: page('admin/Orders'), apps: page('admin/Apps'), prices: page('admin/Prices'),
  subscriptions: page('admin/Subscriptions'), products: page('admin/Products'), meters: page('admin/Meters'), models: page('admin/Models'),
  'rate-limits': page('admin/Models'), storage: page('admin/Storage'), refunds: page('admin/Refunds'), disputes: page('admin/Disputes'),
  access: page('admin/Access'), reconciliation: page('admin/Reconciliation'), audit: page('admin/Audit'), health: page('admin/Health'),
  notifications: page('admin/Notifications'), support: page('admin/Support'),
};
const userPages: Record<string, ReturnType<typeof page>> = {
  '': page('user/Overview'), usage: page('user/Usage'), subscriptions: page('user/Subscriptions'), transactions: page('user/Transactions'),
  apps: page('user/Apps'), storage: page('user/Storage'), 'reset-cards': page('user/ResetCards'), 'gift-codes': page('user/RedeemGift'), notifications: page('user/Notifications'), settings: page('user/Settings'),
};
const Landing = page('store/Landing');
const Catalog = page('store/Catalog');
const ProductDetail = page('store/ProductDetail');

const path = location.pathname.replace(/\/+$/, '') || '/';
const query = new URLSearchParams(location.search);
const legacy: Record<string, string> = { '/admin/catalog': '/dash/products', '/admin/storage': '/dash/storage' };
if (legacy[path]) location.replace(legacy[path] + location.search);
const userMatch = /^\/user\/([A-Za-z0-9_-]{1,100})(?:\/([a-z-]+))?$/.exec(path);
const adminMatch = /^\/dash(?:\/([a-z-]+))?$/.exec(path);
const productMatch = /^\/products\/([A-Za-z0-9_-]{1,128})$/.exec(path);
const legacyHash = /^#\/?(billing|orders|transactions|usage|entitlements|notifications)$/i.exec(location.hash)?.[1]?.toLowerCase();
const viewMap: Record<string, string> = { billing: '', orders: 'transactions', transactions: 'transactions', usage: 'usage', entitlements: 'apps', apps: 'apps', notifications: 'notifications',
  settings: 'settings', subscriptions: 'subscriptions', storage: 'storage', 'reset-cards': 'reset-cards', 'gift-codes': 'gift-codes' };
const surface = userMatch ? 'user' : adminMatch ? 'admin' : productMatch ? 'product' : path === '/store' ? 'store'
  : path === '/user' || legacyHash || query.has('session_id') ? 'redirect' : 'landing';
const area = userMatch?.[2] ?? adminMatch?.[1] ?? '';

const { theme, setTheme } = useThemeMode();
const signingOut = ref(false);
async function signOut() {
  if (signingOut.value) return;
  signingOut.value = true;
  const result = await logoutSession();
  signingOut.value = false;
  if (result.kind === 'ok') { location.assign('/'); return; }
  toast(result.message, 'error');
}

const workspace = computed(() => identity.value?.workspace ?? null);
const denied = computed(() => {
  if (!identity.value) return false;
  if (surface === 'admin') return identity.value.principal_kind !== 'admin';
  if (surface === 'user') return userMatch![1] !== identity.value.user_uuid || userMatch![1] === 'admin';
  return false;
});
const knownArea = computed(() => surface === 'admin' ? area in adminPages : surface === 'user' ? area in userPages : true);

// A failed session request (network, timeout, server error) must not leave the shell waiting forever.
const sessionFailed = computed(() => session.state.kind === 'unavailable' || session.state.kind === 'error');
const sessionMessage = computed(() => (session.state.kind === 'unavailable' || session.state.kind === 'error') && /network|reach|connection|fetch/i.test(session.state.message ?? '')
  ? 'Your connection seems to be offline, or Billing isn’t responding. Nothing was changed.' : 'Billing isn’t responding right now. Nothing was changed. Try again in a moment.');
const retrying = ref(false);
async function retrySession() { retrying.value = true; await loadSession(true); retrying.value = false; }
onMounted(async () => {
  await loadSession();
  if (surface === 'redirect') {
    if (!identity.value) { location.replace(loginPath(location.pathname + location.search)); return; }
    const view = viewMap[query.get('view') ?? legacyHash ?? ''] ?? '';
    const target = identity.value.principal_kind === 'admin' && identity.value.user_uuid === 'admin' ? '/dash' : (identity.value.workspace ?? '/user/' + identity.value.user_uuid);
    location.replace(target + (view && target.startsWith('/user/') ? '/' + view : ''));
  }
  if ((surface === 'user' || surface === 'admin') && signedOut.value) location.replace(loginPath());
});
</script>

<template>
  <a class="skip-link" href="#main-content">Skip to main content</a>

  <AdminShell v-if="surface === 'admin'" :area="area" :theme="theme" :signing-out="signingOut" @set-theme="setTheme" @sign-out="signOut">
    <EmptyState v-if="sessionFailed" :icon="WifiOff" title="Billing couldn’t be reached" :description="sessionMessage">
      <button type="button" class="btn btn-primary" :disabled="retrying" @click="retrySession"><span v-if="retrying" class="spinner" aria-hidden="true" />Try again</button>
    </EmptyState>
    <div v-else-if="session.state.kind === 'loading' || (!identity && !denied)" class="stack-sm" role="status" aria-label="Checking your session">
      <span class="skeleton" style="height:32px;width:240px" /><span class="skeleton" style="height:120px" />
    </div>
    <EmptyState v-else-if="denied" :icon="Lock" title="This area is for Billing administrators" description="Your account doesn’t have a Billing administrator permission. Ask the platform Owner if you need access.">
      <a v-if="workspace" class="btn btn-primary" :href="workspace">Open your Billing</a>
    </EmptyState>
    <component :is="adminPages[area]" v-else-if="knownArea" :area="area" />
    <EmptyState v-else title="Page not found" description="This administration page doesn’t exist."><a class="btn btn-secondary" href="/dash">Go to the overview</a></EmptyState>
  </AdminShell>

  <UserShell v-else-if="surface === 'user'" :base="'/user/' + encodeURIComponent(userMatch![1])" :area="area" :theme="theme" :signing-out="signingOut" @set-theme="setTheme" @sign-out="signOut">
    <EmptyState v-if="sessionFailed" :icon="WifiOff" title="Billing couldn’t be reached" :description="sessionMessage">
      <button type="button" class="btn btn-primary" :disabled="retrying" @click="retrySession"><span v-if="retrying" class="spinner" aria-hidden="true" />Try again</button>
    </EmptyState>
    <div v-else-if="session.state.kind === 'loading' || (!identity && !denied)" class="stack-sm" role="status" aria-label="Checking your session">
      <span class="skeleton" style="height:40px;width:280px" /><span class="skeleton" style="height:160px" />
    </div>
    <EmptyState v-else-if="denied" :icon="Lock" title="This workspace belongs to another account" description="You can only open the Billing workspace of the account you are signed in with. Switch accounts from the account menu if needed.">
      <a v-if="workspace" class="btn btn-primary" :href="workspace">Open your Billing</a>
    </EmptyState>
    <component :is="userPages[area]" v-else-if="knownArea" :base="'/user/' + encodeURIComponent(userMatch![1])" :uuid="userMatch![1]" />
    <EmptyState v-else title="Page not found" description="This page doesn’t exist in your Billing workspace."><a class="btn btn-secondary" :href="'/user/' + encodeURIComponent(userMatch![1])">Go to the overview</a></EmptyState>
  </UserShell>

  <StoreShell v-else-if="surface === 'store' || surface === 'product' || surface === 'landing'" :theme="theme" :current="surface === 'landing' ? 'home' : 'store'" :signing-out="signingOut" @set-theme="setTheme" @sign-out="signOut">
    <Landing v-if="surface === 'landing'" />
    <Catalog v-else-if="surface === 'store'" />
    <ProductDetail v-else :product-id="productMatch![1]" />
  </StoreShell>

  <div v-else class="loading-row" role="status" style="justify-content:center;min-height:60vh"><span class="spinner" aria-hidden="true" /> Opening your Billing…</div>

  <UiToaster />
  <UiConfirm />
</template>
