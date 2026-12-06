<script setup lang="ts">
import { computed } from 'vue';
import { HardDrive, Sparkles } from '@lucide/vue';
import type { ResourceState, UsageSummary } from '../lib/api-types';
import { formatBytes, formatDateTime } from '../lib/billing-api';
import StateCard from './StateCard.vue';

const props = defineProps<{
  state: ResourceState<UsageSummary>;
  retrying: boolean;
  loginUrl?: string;
  /** 'storage' shows only the storage allocation (the Storage page). */
  focus?: 'all' | 'storage';
}>();

const emit = defineEmits<{
  retry: [];
}>();

function progressTone(percent: number): string {
  if (percent <= 0) return 'quota-progress--exhausted';
  if (percent <= 20) return 'quota-progress--low';
  return '';
}

const showQuota = computed(() => props.focus !== 'storage');
const windows = computed(() => props.state.kind !== 'ready' ? [] : [
  { key: 'session', label: '5-hour window', window: props.state.data.session },
  { key: 'weekly', label: 'Weekly window', window: props.state.data.weekly },
]);
const storageIncluded = computed(() => props.state.kind === 'ready' && Boolean(props.state.data.storage)
  && Number(props.state.data.storage!.limit_bytes) > 0);

const storagePercentUsed = computed(() => {
  if (props.state.kind !== 'ready' || !props.state.data.storage) return null;
  const used = Number(props.state.data.storage.used_bytes);
  const limit = Number(props.state.data.storage.limit_bytes);
  if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((used / limit) * 100)));
});
</script>

<template>
  <div class="section-stack">
    <StateCard
      v-if="state.kind !== 'ready'"
      :state="state"
      :login-url="loginUrl"
      :retrying="retrying"
      doc-href="/user/docs/usage.html"
      doc-label="Quota & usage rules"
      @retry="emit('retry')"
    />

    <template v-else>
      <section v-if="showQuota" aria-label="Plan quota windows and extra credits" class="quota-grid">
        <article v-for="item in windows" :key="item.key" class="ui-card quota-card">
          <div class="section-head">
            <p class="metric-label">{{ item.label }}</p>
            <span
              v-if="item.window.included !== false"
              class="status-pill tabular"
              :class="item.window.remaining_percent <= 20 ? 'status-pill--warning' : 'status-pill--primary'"
            >
              {{ item.window.remaining_percent }}% left
            </span>
          </div>
          <template v-if="item.window.included !== false">
            <p class="metric-value tabular">{{ item.window.remaining_percent }}% remaining</p>
            <progress
              class="quota-progress"
              :class="progressTone(item.window.remaining_percent)"
              :value="item.window.remaining_percent"
              max="100"
              :aria-label="item.label + ' remaining percentage'"
            />
            <p class="metric-meta tabular">
              {{ item.window.resets_at ? 'Resets ' + formatDateTime(item.window.resets_at) : 'Full allowance available' }}
            </p>
          </template>
          <template v-else>
            <p class="metric-value">Not included</p>
            <p class="metric-meta">Your current plan has no AI allowance for this window.</p>
          </template>
        </article>

        <article class="ui-card quota-card quota-card--credits">
          <div class="section-head">
            <p class="metric-label">Extra AI credits</p>
            <Sparkles :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <p class="metric-value tabular">{{ state.data.extra_credits.available }}</p>
          <div class="state-meta-row">
            <span
              class="status-pill"
              :class="state.data.allow_extra_usage ? 'status-pill--success' : ''"
            >
              {{ state.data.allow_extra_usage ? 'Used after your plan allowance' : 'Not used by your plan' }}
            </span>
          </div>
          <p class="metric-meta">
            Purchased credits are kept separately. Plan resets never clear them.
          </p>
        </article>
      </section>

      <section v-if="state.data.storage" class="ui-card quota-card" aria-labelledby="storage-heading">
        <div class="section-head">
          <div>
            <h2 id="storage-heading" class="section-heading">File storage</h2>
            <p class="section-sub">Space used by files you keep in Aryuki Apps.</p>
          </div>
          <span v-if="storageIncluded" class="status-pill">
            <HardDrive :size="14" :stroke-width="1.75" aria-hidden="true" />
            <span class="tabular">{{ storagePercentUsed }}% used</span>
          </span>
        </div>
        <template v-if="storageIncluded">
        <p class="metric-value tabular">
          {{ formatBytes(state.data.storage.used_bytes) }} / {{ formatBytes(state.data.storage.limit_bytes) }}
        </p>
        <progress
          class="quota-progress"
          :class="storagePercentUsed !== null && storagePercentUsed >= 90 ? 'quota-progress--exhausted' : storagePercentUsed !== null && storagePercentUsed >= 80 ? 'quota-progress--low' : ''"
          :value="storagePercentUsed ?? 0"
          max="100"
          aria-label="Storage space used percentage"
        />
        </template>
        <template v-else>
          <p class="metric-value">No storage included</p>
          <p class="metric-meta">Storage becomes available when an App you use includes it or you add more.</p>
        </template>
      </section>
      <p v-else-if="!showQuota" class="ui-card">Storage is not available for your account yet.</p>

      <section
        v-if="showQuota && (state.data.reset_cards || (state.data.meters && state.data.meters.length > 0))"
        aria-labelledby="additional-balances-heading"
      >
        <div class="section-head">
          <div>
            <h2 id="additional-balances-heading" class="section-heading">Other balances</h2>
            <p class="section-sub">Reset cards and App resource balances on your account.</p>
          </div>
        </div>

        <div class="grouped-list">
          <div v-if="state.data.reset_cards" class="list-row">
            <div class="list-row-main">
              <p class="list-row-title">Reset cards</p>
              <p class="list-row-sub">Use one to refresh a usage window early.</p>
            </div>
            <div class="list-row-meta">
              <span class="status-pill status-pill--primary tabular">
                {{ state.data.reset_cards.available }} available
              </span>
            </div>
          </div>

          <div v-for="meter in state.data.meters ?? []" :key="meter.meter_code" class="list-row">
            <div class="list-row-main">
              <p class="list-row-title mono">{{ meter.meter_code }}</p>
              <p class="list-row-sub">App resource balance</p>
            </div>
            <div class="list-row-meta">
              <span class="status-pill tabular">{{ meter.available }}</span>
            </div>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>
