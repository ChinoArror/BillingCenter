<script setup lang="ts">
import { onMounted, ref } from 'vue';

type Counts = { catalog?: Array<{state:string;count:number}>; payments?: Array<{payment_status:string;count:number}>;
  storage?: {logical_bytes:number} };
const counts=ref<Counts>();
const error=ref(false);
async function load() {
  error.value=false;
  counts.value=undefined;
  try {
    const response=await fetch('/v1/admin/overview',{credentials:'same-origin',signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error('Overview unavailable');
    counts.value=await response.json() as Counts;
  } catch { error.value=true; }
}
onMounted(load);
</script>

<template>
  <section class="ui-card section-stack" aria-labelledby="overview-title">
    <h2 id="overview-title">Billing overview</h2>
    <p v-if="error" role="alert">We couldn't load the overview. <button type="button" class="ui-button-secondary" @click="load">Try again</button></p>
    <p v-else-if="!counts" role="status">Loading overview…</p>
    <dl v-else class="section-stack">
      <div v-if="counts.catalog"><dt>Catalog products</dt><dd>{{ counts.catalog.length ? counts.catalog.map(item => item.count + ' ' + item.state).join(' · ') : 'No products yet' }}</dd></div>
      <div v-if="counts.payments"><dt>Orders by payment status</dt><dd>{{ counts.payments.length ? counts.payments.map(item => item.count + ' ' + item.payment_status).join(' · ') : 'No orders yet' }}</dd></div>
      <div v-if="counts.storage"><dt>Recorded storage</dt><dd>{{ counts.storage.logical_bytes.toLocaleString('en') }} bytes</dd></div>
    </dl>
  </section>
</template>
