<script setup lang="ts">
import { ArrowRight, BookOpen, Boxes, HardDrive, Store, Wallet, Zap } from '@lucide/vue';
defineProps<{ signedIn: boolean }>();
</script>

<template>
  <div class="landing">
    <header class="landing-wrap landing-header">
      <a class="brand-link" href="/">
        <span class="ui-logo-badge"><Wallet :size="20" aria-hidden="true" /></span>
        <strong>Aryuki Billing</strong>
      </a>
      <nav aria-label="Site navigation">
        <a href="/store">Store</a>
        <a href="/user/docs">User Docs</a>
        <a href="/dev/docs">Developer Docs</a>
      </nav>
      <slot name="account"><a class="ui-button-secondary" href="/user">{{ signedIn ? 'Open Billing' : 'Sign in' }}</a></slot>
    </header>

    <main id="main-content" class="landing-wrap">
      <section class="landing-intro" aria-labelledby="landing-title">
        <div class="landing-copy">
          <h1 id="landing-title">Billing for your Aryuki apps</h1>
          <p>Review what you have access to, track AI credits and storage, and see your orders in one account.</p>
          <div class="landing-actions">
            <a class="ui-button-primary" href="/user">Open Billing <ArrowRight :size="17" aria-hidden="true" /></a>
            <a class="ui-button-secondary" href="/store"><Store :size="18" aria-hidden="true" /> Visit the Store</a>
          </div>
        </div>
        <div class="landing-guide">
          <BookOpen :size="24" aria-hidden="true" />
          <h2>Purchases and billing</h2>
          <p>Published one-time App offers use HKD and Stripe Checkout. See the billing guide for order status and refund information.</p>
          <a href="/user/docs/payments.html">Read the billing guide <ArrowRight :size="15" aria-hidden="true" /></a>
        </div>
      </section>
      <section class="landing-topics" aria-label="Billing features">
        <div><Boxes :size="22" aria-hidden="true" /><h2>App access</h2><p>See your active entitlements and review published offers in the Store.</p></div>
        <div><Zap :size="22" aria-hidden="true" /><h2>AI credits</h2><p>Check plan usage and any separate credit balance in your Billing workspace.</p></div>
        <div><HardDrive :size="22" aria-hidden="true" /><h2>Storage</h2><p>Review storage usage and the capacity available for supported apps.</p></div>
      </section>
    </main>
    <footer class="landing-wrap landing-footer"><span>Aryuki Billing</span><a href="/user/docs">User Docs</a><a href="/dev/docs">Developer Docs</a></footer>
  </div>
</template>

<style scoped>
.landing { min-block-size:100dvh; }
.landing-wrap { width:min(100% - 2rem, 75rem); margin-inline:auto; }
.landing-header { min-block-size:5rem; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; column-gap:1.5rem; row-gap:.5rem; padding-block:.75rem; border-bottom:1px solid var(--divider); }
.landing-header nav,.landing-actions { display:flex; align-items:center; flex-wrap:wrap; gap:.75rem 1.25rem; }
.landing-header nav a,.landing-footer a { color:var(--text-secondary); text-decoration:none; }
.landing-header nav a { display:inline-flex; align-items:center; min-height:44px; }
.landing-header nav a:hover,.landing-footer a:hover { color:var(--text-primary); text-decoration:underline; }
.landing-intro { padding-block:clamp(3rem,8vw,7.5rem) 3.5rem; display:grid; grid-template-columns:minmax(0,1.7fr) minmax(0,1fr); gap:2rem clamp(2rem,7vw,6rem); align-items:end; }
.landing-copy { max-inline-size:43rem; }
.landing-copy h1 { font-size:clamp(2.5rem,6vw,5rem); line-height:1.02; letter-spacing:-.038em; margin:0; text-wrap:balance; }
.landing-copy p { font-size:1.125rem; color:var(--text-secondary); line-height:1.55; margin-block:1.4rem 1.75rem; max-inline-size:33rem; }
.landing-guide { border:1px solid var(--border); border-radius:var(--radius-md); background:var(--surface); padding:1.5rem; }
.landing-guide > svg,.landing-topics svg { color:var(--primary); }
.landing-guide h2,.landing-topics h2 { font-size:1.2rem; margin-block:.8rem .45rem; }
.landing-guide p,.landing-topics p { color:var(--text-secondary); line-height:1.55; margin-block:0 1rem; }
.landing-guide a { display:inline-flex; align-items:center; gap:.4rem; min-height:44px; }
.landing-topics { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); column-gap:2rem; row-gap:1rem; border-top:1px solid var(--divider); padding-block:1.8rem; }
.landing-footer { display:flex; flex-wrap:wrap; gap:1.4rem; border-top:1px solid var(--divider); color:var(--text-secondary); padding-block:1.25rem; }
.landing-footer span { margin-inline-end:auto; }
@media (max-width:46rem) {
  .landing-header nav { order:3; width:100%; }
  .landing-intro,.landing-topics { grid-template-columns:1fr; }
  .landing-topics > div + div { border-top:1px solid var(--divider); padding-top:1rem; }
}
</style>
