<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { Info, RefreshCw, Sparkles } from '@lucide/vue';
import { useResource } from '../../lib/resource';
import { count, dateTime, relative, timeZone } from '../../lib/format';
import { credits } from '../../lib/credits';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';

const props = defineProps<{ base: string; uuid: string }>();
type Window = { remaining_percent: number; resets_at: string | null; included?: boolean };
type Usage = { session: Window; weekly: Window; extra_credits: { available: number | string }; allow_extra_usage: boolean; reset_cards?: { available: number } };
type Meter = { app_id: string; meter_code: string; display_name: string; unit: string; available: number; used: number; limit: number; reserved: number; meter_kind: string };
const usage = useResource<Usage>(() => '/v1/me/usage');
const meters = useResource<{ items: Meter[] }>(() => '/v1/me/meters');
const windows = computed(() => usage.data.value ? [
  { key: 'session', title: '5-hour window', help: 'Short-term allowance that refills 5 hours after you start using it.', w: usage.data.value.session },
  { key: 'weekly', title: 'Weekly window', help: 'Longer allowance that refills 7 days after you start using it.', w: usage.data.value.weekly },
] : []);
const tone = (p: number) => p <= 0 ? 'danger' : p <= 20 ? 'warning' : 'success';
onMounted(() => { void usage.load(); void meters.load(); });
</script>

<template>
  <PageHeader title="Usage" description="How much AI allowance you have left, your separate extra credits and App resource balances." docs="/user/docs/en/usage.html#allowance">
    <button type="button" class="btn btn-secondary" :disabled="usage.state.value === 'refreshing'" @click="usage.load(); meters.load()"><RefreshCw :size="15" aria-hidden="true" :class="{ spinner: false }" />Check again</button>
  </PageHeader>
  <StateView :state="usage.state.value" :error="usage.error.value" :has-data="!!usage.data.value" label="usage" @retry="usage.load">
    <section class="value-grid" aria-label="AI allowance">
      <article v-for="item in windows" :key="item.key" class="value-card">
        <h2>{{ item.title }}</h2>
        <template v-if="item.w.included !== false">
          <span class="value-big">{{ item.w.remaining_percent }}% <small style="font-size:var(--text-md);color:var(--text-2)">left</small></span>
          <div class="meter" :data-tone="tone(item.w.remaining_percent)" role="meter" :aria-valuenow="item.w.remaining_percent" aria-valuemin="0" aria-valuemax="100" :aria-label="item.title + ' remaining'"><span :style="{ width: item.w.remaining_percent + '%' }" /></div>
          <span class="value-sub">{{ item.w.resets_at ? 'Refills ' + relative(item.w.resets_at) + ' · ' + dateTime(item.w.resets_at) : 'Full — the window starts when you next use AI.' }}</span>
          <span v-if="item.w.remaining_percent <= 0" class="badge" data-tone="danger">Used up until it refills</span>
        </template>
        <template v-else>
          <span class="value-big" style="font-size:var(--text-2xl)">Not included</span>
          <span class="value-sub">None of your current plans include this window. Extra AI credits can still be used where an App supports them.</span>
        </template>
        <span class="subtle-text">{{ item.help }}</span>
      </article>
      <article class="value-card">
        <h2><Sparkles :size="16" aria-hidden="true" />Extra AI credits</h2>
        <span class="value-big">{{ credits(usage.data.value!.extra_credits.available) }}</span>
        <span class="badge" :data-tone="usage.data.value!.allow_extra_usage ? 'success' : undefined">{{ usage.data.value!.allow_extra_usage ? 'Used after your plan allowance' : 'Not drawn automatically' }}</span>
        <span class="value-sub">1 credit = US$1 of AI usage. Purchased or gifted credits are kept separately; plan resets and reset cards never change them. <a href="/user/docs/en/usage.html#extra-credits">Learn more</a></span>
      </article>
    </section>
    <div class="callout" data-tone="neutral"><Info :size="18" aria-hidden="true" /><div class="callout-body"><span>Times are shown in your time zone ({{ timeZone }}). Remaining allowance is shown as a percentage of your plan's 5-hour and weekly windows. <a href="/user/docs/en/usage.html#allowance">How usage works</a></span></div></div>
  </StateView>

  <section class="stack">
    <h2 style="font-size:var(--text-xl)">App resources</h2>
    <StateView :state="meters.state.value" :error="meters.error.value" :has-data="!!meters.data.value" label="App resources" @retry="meters.load">
      <p v-if="!meters.data.value?.items.length" class="muted">None of your Apps use resource balances such as exports or projects.</p>
      <div v-else class="list">
        <div v-for="meter in meters.data.value.items" :key="meter.app_id + meter.meter_code" class="list-row" style="display:grid;gap:8px">
          <div class="row-between"><span><strong>{{ meter.display_name }}</strong> <span class="subtle-text">· {{ meter.app_id }}</span></span><span class="tabular">{{ count(meter.available) }} of {{ count(meter.limit) }} {{ meter.unit }}{{ meter.limit === 1 ? '' : 's' }} available</span></div>
          <div class="meter" :data-tone="meter.limit && meter.available / meter.limit <= 0.2 ? 'warning' : undefined"><span :style="{ width: (meter.limit ? Math.max(0, Math.min(100, meter.available / meter.limit * 100)) : 0) + '%' }" /></div>
          <span class="subtle-text">{{ meter.meter_kind === 'capacity' ? 'Capacity: frees up when you remove items.' : 'Consumable: used up as you go.' }}<template v-if="meter.reserved"> {{ count(meter.reserved) }} reserved by work in progress.</template></span>
        </div>
      </div>
    </StateView>
  </section>
</template>
