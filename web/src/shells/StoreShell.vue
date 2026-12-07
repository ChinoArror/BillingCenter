<script setup lang="ts">
import { Boxes, LogIn } from '@lucide/vue';
import { identity, loginPath, session } from '../lib/session';
import type { ThemeMode } from '../lib/theme';
import AccountMenu from './AccountMenu.vue';
import NotificationBell from './NotificationBell.vue';

// Public surfaces (landing, store, product pages): their own header, no workspace navigation.
const props = withDefaults(defineProps<{ theme: ThemeMode; current?: 'home' | 'store'; signingOut?: boolean }>(), { current: 'store' });
const emit = defineEmits<{ setTheme: [mode: ThemeMode]; signOut: [] }>();
</script>

<template>
  <div class="store-shell">
    <header class="topbar">
      <a class="brand" href="/"><span class="brand-mark" aria-hidden="true"><Boxes :size="17" /></span><span class="brand-name">Aryuki Billing</span></a>
      <nav class="topnav" aria-label="Site">
        <a href="/store" :aria-current="props.current === 'store' ? 'page' : undefined">Store</a>
        <a href="/user/docs">Help</a>
        <a href="/dev/docs">Developers</a>
      </nav>
      <div class="topbar-actions">
        <template v-if="identity">
          <a class="btn btn-secondary btn-sm" :href="identity.workspace ?? '/user'">{{ identity.principal_kind === 'admin' ? 'Administration' : 'Your Billing' }}</a>
          <NotificationBell :admin="identity.principal_kind === 'admin'" :inbox-href="identity.principal_kind === 'admin' ? '/dash/notifications' : (identity.workspace ?? '/user') + '/notifications'" />
          <AccountMenu :theme="theme" :signing-out="signingOut" @set-theme="emit('setTheme', $event)" @sign-out="emit('signOut')" />
        </template>
        <a v-else-if="session.state.kind !== 'loading'" class="btn btn-primary btn-sm" :href="loginPath()"><LogIn :size="15" aria-hidden="true" />Sign in</a>
      </div>
    </header>
    <main id="main-content" tabindex="-1"><slot /></main>
    <footer class="site-footer"><div class="store-wrap"><span>© 2026 Aryuki · Payments are processed by Stripe</span><a href="/user/docs/en/payments.html">Purchases and refunds</a><a href="/user/docs">User guide</a><a href="/dev/docs">Developer docs</a></div></footer>
  </div>
</template>
