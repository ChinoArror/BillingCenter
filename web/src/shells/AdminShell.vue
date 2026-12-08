<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  Activity, AppWindow, BadgeCheck, BookOpen, Boxes, BrainCircuit, ChevronDown, ChevronsLeft, ChevronsRight, CircleDollarSign, Code2, Gauge, Gift, HardDrive,
  LayoutDashboard, Menu, Package, Receipt, RotateCcw, ScrollText, ShieldAlert, ShieldCheck, Store, Tag, Ticket, Users, Bell, Wrench, LifeBuoy } from '@lucide/vue';
import { hasScope, identity, isOwner } from '../lib/session';
import type { ThemeMode } from '../lib/theme';
import AccountMenu from './AccountMenu.vue';
import NotificationBell from './NotificationBell.vue';

// Administration console: wide, compact, task-grouped navigation. Only areas the signed-in administrator can use
// are listed; the server enforces every scope again.
const props = defineProps<{ area: string; theme: ThemeMode; signingOut?: boolean }>();
const emit = defineEmits<{ setTheme: [mode: ThemeMode]; signOut: [] }>();
type Item = { id: string; label: string; icon: unknown; show: () => boolean };
const groups: Array<{ id: string; label: string; items: Item[] }> = [
  { id: 'customers', label: 'Customers', items: [
    { id: 'users', label: 'Users', icon: Users, show: () => hasScope('operations:read') },
    { id: 'gifts', label: 'Gifts', icon: Gift, show: () => hasScope('operations:read') },
    { id: 'registration-gifts', label: 'Gift codes', icon: Ticket, show: () => hasScope('operations:read') },
  ] },
  { id: 'commerce', label: 'Commerce', items: [
    { id: 'orders', label: 'Orders', icon: Receipt, show: () => hasScope('operations:read') },
    { id: 'refunds', label: 'Refunds', icon: RotateCcw, show: () => hasScope('payments:refund') },
    { id: 'disputes', label: 'Disputes', icon: ShieldAlert, show: () => hasScope('payments:refund') },
    { id: 'products', label: 'Products', icon: Package, show: () => hasScope('catalog:write') },
    { id: 'prices', label: 'Prices', icon: Tag, show: () => hasScope('catalog:write') },
    { id: 'subscriptions', label: 'Subscription plans', icon: CircleDollarSign, show: () => hasScope('catalog:write') },
  ] },
  { id: 'resources', label: 'Resources', items: [
    { id: 'apps', label: 'Applications', icon: AppWindow, show: () => hasScope('operations:read') },
    { id: 'meters', label: 'Meters', icon: Gauge, show: () => hasScope('grants:write') },
    { id: 'models', label: 'AI models', icon: BrainCircuit, show: () => hasScope('operations:read') },
    { id: 'storage', label: 'Storage', icon: HardDrive, show: () => hasScope('storage:admin') },
  ] },
  { id: 'operations', label: 'Operations', items: [
    { id: 'reconciliation', label: 'Reconciliation', icon: Wrench, show: () => hasScope('operations:read') },
    { id: 'audit', label: 'Audit log', icon: ScrollText, show: () => hasScope('operations:read') },
    { id: 'health', label: 'System health', icon: Activity, show: () => hasScope('operations:read') },
    { id: 'access', label: 'Administrator access', icon: ShieldCheck, show: () => isOwner.value },
    { id: 'support', label: 'Support contact', icon: LifeBuoy, show: () => isOwner.value },
    { id: 'notifications', label: 'Notifications', icon: Bell, show: () => true },
  ] },
];
const visible = computed(() => groups.map(group => ({ ...group, items: group.items.filter(item => item.show()) })).filter(group => group.items.length));
const storedCollapsed = (() => { try { return JSON.parse(localStorage.getItem('billing-admin-nav') ?? '{}'); } catch { return {}; } })();
const closedGroups = ref<Record<string, boolean>>(storedCollapsed.groups ?? {});
const collapsed = ref<boolean>(storedCollapsed.rail ?? false);
const navOpen = ref(false);
watch([closedGroups, collapsed], () => { try { localStorage.setItem('billing-admin-nav', JSON.stringify({ groups: closedGroups.value, rail: collapsed.value })); } catch { /* storage unavailable */ } }, { deep: true });
const href = (id: string) => '/dash' + (id ? '/' + id : '');
const current = (id: string) => (props.area || '') === id || (id === 'users' && props.area === 'reset-cards') || (id === 'models' && props.area === 'rate-limits');
function toggleGroup(id: string) { closedGroups.value = { ...closedGroups.value, [id]: !closedGroups.value[id] }; }
function onKey(event: KeyboardEvent) { if (event.key === 'Escape' && navOpen.value) navOpen.value = false; }
onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));
void [BadgeCheck, Boxes, LayoutDashboard];
</script>

<template>
  <div class="admin-shell" data-density="compact" :data-collapsed="collapsed" :data-nav-open="navOpen">
    <button v-if="navOpen" type="button" class="nav-backdrop" aria-label="Close navigation" @click="navOpen = false" />
    <aside id="admin-navigation" class="admin-side" aria-label="Administration">
      <div class="admin-side-head">
        <a class="brand" href="/dash"><span class="brand-mark" aria-hidden="true"><Boxes :size="17" /></span><span class="brand-name">Aryuki Billing<small>Administration</small></span></a>
        <span class="tip collapse-button" data-place="bottom"><button type="button" class="btn btn-icon btn-sm" :aria-label="collapsed ? 'Expand navigation' : 'Collapse navigation'" :aria-pressed="collapsed" @click="collapsed = !collapsed">
          <ChevronsRight v-if="collapsed" :size="16" aria-hidden="true" /><ChevronsLeft v-else :size="16" aria-hidden="true" /></button><span class="tip-bubble" aria-hidden="true">{{ collapsed ? 'Expand' : 'Collapse' }}</span></span>
      </div>
      <nav class="admin-nav" aria-label="Administration areas" @click="navOpen = false">
        <a class="nav-link" :href="href('')" :aria-current="!area ? 'page' : undefined" :title="collapsed ? 'Overview' : undefined"><LayoutDashboard :size="17" aria-hidden="true" /><span class="nav-label">Overview</span></a>
        <div v-for="group in visible" :key="group.id" class="nav-group">
          <button type="button" class="nav-group-toggle" :aria-expanded="!closedGroups[group.id]" :aria-controls="'group-' + group.id" @click.stop="toggleGroup(group.id)">
            <span>{{ group.label }}</span><ChevronDown :size="14" aria-hidden="true" />
          </button>
          <div v-show="!closedGroups[group.id] || group.items.some(item => current(item.id))" :id="'group-' + group.id">
            <a v-for="item in group.items" :key="item.id" class="nav-link" :href="href(item.id)" :aria-current="current(item.id) ? 'page' : undefined" :title="collapsed ? item.label : undefined">
              <component :is="item.icon" :size="17" aria-hidden="true" /><span class="nav-label">{{ item.label }}</span>
            </a>
          </div>
        </div>
      </nav>
      <div class="admin-side-foot">
        <a class="nav-link" href="/user/docs/en/admin.html" :title="collapsed ? 'Administrator guide' : undefined"><BookOpen :size="17" aria-hidden="true" /><span class="nav-label">Administrator guide</span></a>
        <a class="nav-link" href="/dev/docs" :title="collapsed ? 'Developer docs' : undefined"><Code2 :size="17" aria-hidden="true" /><span class="nav-label">Developer docs</span></a>
        <a class="nav-link" href="/store" :title="collapsed ? 'Open the store' : undefined"><Store :size="17" aria-hidden="true" /><span class="nav-label">Open the store</span></a>
      </div>
    </aside>
    <div class="admin-main">
      <header class="topbar admin-topbar">
        <button type="button" class="btn btn-icon admin-menu-button" aria-controls="admin-navigation" :aria-expanded="navOpen" aria-label="Open navigation" @click="navOpen = !navOpen"><Menu :size="20" aria-hidden="true" /></button>
        <span class="subtle-text">Billing administration</span>
        <div class="topbar-actions">
          <NotificationBell admin inbox-href="/dash/notifications" />
          <AccountMenu v-if="identity" :theme="theme" :signing-out="signingOut" @set-theme="emit('setTheme', $event)" @sign-out="emit('signOut')" />
        </div>
      </header>
      <main id="main-content" class="admin-content" tabindex="-1"><slot /></main>
    </div>
  </div>
</template>
