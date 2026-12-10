<script setup lang="ts">
import { computed } from 'vue';
import { Bell, Boxes, CreditCard, Gauge, HardDrive, Home, LayoutGrid, Receipt, RefreshCcw, Settings, Store, Gift } from '@lucide/vue';
import { accountOrigin, identity } from '../lib/session';
import type { ThemeMode } from '../lib/theme';
import AccountMenu from './AccountMenu.vue';
import NotificationBell from './NotificationBell.vue';
import StorageOverLimitNotice from '../components/StorageOverLimitNotice.vue';

// Personal workspace: readable, value-first pages with a calm side navigation (tabs on small screens).
const props = defineProps<{ base: string; area: string; theme: ThemeMode; signingOut?: boolean }>();
const emit = defineEmits<{ setTheme: [mode: ThemeMode]; signOut: [] }>();
const items = computed(() => [
  ['', 'Overview', Home], ['usage', 'Usage', Gauge], ['apps', 'My Apps', LayoutGrid], ['subscriptions', 'Subscriptions', CreditCard],
  ['transactions', 'Transactions', Receipt], ['storage', 'Storage', HardDrive], ['reset-cards', 'Reset cards', RefreshCcw], ['gift-codes', 'Redeem gift code', Gift],
  ['notifications', 'Notifications', Bell], ['settings', 'Settings', Settings],
] as const);
const href = (part: string) => props.base + (part ? '/' + part : '');
</script>

<template>
  <div class="user-shell">
    <header class="topbar">
      <a class="brand" :href="base"><span class="brand-mark" aria-hidden="true"><Boxes :size="17" /></span><span class="brand-name">Aryuki Billing</span></a>
      <nav class="topnav" aria-label="Site">
        <a href="/store"><Store :size="15" aria-hidden="true" style="display:inline;vertical-align:-2px;margin-right:4px" />Store</a>
        <a href="/user/docs">Help</a>
      </nav>
      <div class="topbar-actions">
        <NotificationBell :inbox-href="href('notifications')" :settings-href="href('settings')" />
        <AccountMenu v-if="identity" :theme="theme" :signing-out="signingOut" @set-theme="emit('setTheme', $event)" @sign-out="emit('signOut')" />
      </div>
    </header>
    <div class="user-frame">
      <nav class="user-nav" aria-label="Your Billing">
        <a v-for="[part, label, icon] in items" :key="part" :href="href(part)" :aria-current="area === part ? 'page' : undefined"><component :is="icon" :size="18" aria-hidden="true" />{{ label }}</a>
        <div class="user-nav-sep" role="separator" />
        <a :href="accountOrigin + '/user'">Aryuki account</a>
      </nav>
      <main id="main-content" class="user-content" tabindex="-1">
        <nav class="tabs user-tabs" aria-label="Your Billing">
          <a v-for="[part, label] in items" :key="part" class="tab" :href="href(part)" :aria-current="area === part ? 'page' : undefined">{{ label }}</a>
        </nav>
        <StorageOverLimitNotice :base="base" />
        <slot />
      </main>
    </div>
    <footer class="site-footer"><div class="store-wrap"><span>© 2026 Aryuki</span><a href="/user/docs">User guide</a><a href="/dev/docs">Developer docs</a><a :href="accountOrigin + '/privacy'">Privacy</a></div></footer>
  </div>
</template>
