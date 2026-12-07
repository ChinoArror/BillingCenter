<script setup lang="ts">
import { ArrowRight, Gauge, HardDrive, LayoutGrid, Receipt } from '@lucide/vue';
import { identity, loginPath } from '../../lib/session';
</script>

<template>
  <div class="store-wrap">
    <section class="landing-hero">
      <h1>Billing for your Aryuki Apps</h1>
      <p>See which Apps you can use, how much AI allowance and storage you have left, and every purchase — with the same Aryuki account you already use.</p>
      <div class="row">
        <a v-if="identity" class="btn btn-primary btn-lg" :href="identity.workspace ?? '/user'">{{ identity.principal_kind === 'admin' ? 'Open administration' : 'Open your Billing' }} <ArrowRight :size="17" aria-hidden="true" /></a>
        <a v-else class="btn btn-primary btn-lg" :href="loginPath('/user')">Sign in <ArrowRight :size="17" aria-hidden="true" /></a>
        <a class="btn btn-secondary btn-lg" href="/store">Browse the store</a>
      </div>
    </section>
    <section class="landing-features" aria-label="What you can do">
      <div class="feature"><LayoutGrid :size="22" aria-hidden="true" /><h2>Your Apps</h2><p>Lifetime purchases, subscriptions, gifts and free Apps in one list, with how long access lasts.</p></div>
      <div class="feature"><Gauge :size="22" aria-hidden="true" /><h2>AI allowance</h2><p>Remaining 5-hour and weekly allowance, separate extra credits, and reset cards.</p></div>
      <div class="feature"><HardDrive :size="22" aria-hidden="true" /><h2>Storage</h2><p>How much space your files use in Apps that store files with Billing.</p></div>
      <div class="feature"><Receipt :size="22" aria-hidden="true" /><h2>Purchases</h2><p>Every order with its real payment status; pending payments are never shown as paid.</p></div>
    </section>
  </div>
</template>
