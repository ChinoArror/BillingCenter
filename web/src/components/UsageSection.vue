<script setup lang="ts">
import { computed } from 'vue';
import { HardDrive, Sparkles } from '@lucide/vue';
import type { ResourceState, UsageSummary } from '../lib/api-types';
import { BILLING_ENDPOINTS, formatBytes, formatDateTime } from '../lib/billing-api';
import StateCard from './StateCard.vue';

const props = defineProps<{
  state: ResourceState<UsageSummary>;
  retrying: boolean;
  loginUrl?: string;
}>();

const emit = defineEmits<{
  retry: [];
}>();

function progressTone(percent: number): string {
  if (percent <= 0) return 'quota-progress--exhausted';
  if (percent <= 20) return 'quota-progress--low';
  return '';
}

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
      :endpoint="BILLING_ENDPOINTS.usage"
      :login-url="loginUrl"
      :retrying="retrying"
      doc-href="/user/docs/usage.html"
      doc-label="Quota & usage rules"
      @retry="emit('retry')"
    />

    <template v-else>
      <section aria-label="Plan quota windows and extra credits" class="quota-grid">
        <article class="ui-card quota-card">
          <div class="section-head">
            <p class="metric-label">5-Hour Session Window</p>
            <span
              class="status-pill tabular"
              :class="state.data.session.remaining_percent <= 20 ? 'status-pill--warning' : 'status-pill--primary'"
            >
              {{ state.data.session.remaining_percent }}% left
            </span>
          </div>
          <p class="metric-value tabular">{{ state.data.session.remaining_percent }}% remaining</p>
          <progress
            class="quota-progress"
            :class="progressTone(state.data.session.remaining_percent)"
            :value="state.data.session.remaining_percent"
            max="100"
            aria-label="5-hour session window remaining percentage"
          />
          <p class="metric-meta tabular">
            Resets: {{ formatDateTime(state.data.session.resets_at) }}
          </p>
        </article>

        <article class="ui-card quota-card">
          <div class="section-head">
            <p class="metric-label">7-Day Weekly Window</p>
            <span
              class="status-pill tabular"
              :class="state.data.weekly.remaining_percent <= 20 ? 'status-pill--warning' : 'status-pill--primary'"
            >
              {{ state.data.weekly.remaining_percent }}% left
            </span>
          </div>
          <p class="metric-value tabular">{{ state.data.weekly.remaining_percent }}% remaining</p>
          <progress
            class="quota-progress"
            :class="progressTone(state.data.weekly.remaining_percent)"
            :value="state.data.weekly.remaining_percent"
            max="100"
            aria-label="7-day weekly window remaining percentage"
          />
          <p class="metric-meta tabular">
            Resets: {{ formatDateTime(state.data.weekly.resets_at) }}
          </p>
        </article>

        <article class="ui-card quota-card quota-card--credits">
          <div class="section-head">
            <p class="metric-label">Extra AI Credits (Separate)</p>
            <Sparkles :size="16" :stroke-width="1.75" aria-hidden="true" />
          </div>
          <p class="metric-value tabular">{{ state.data.extra_credits.available }}</p>
          <div class="state-meta-row">
            <span
              class="status-pill"
              :class="state.data.allow_extra_usage ? 'status-pill--success' : ''"
            >
              {{ state.data.allow_extra_usage ? 'Extra usage enabled' : 'Extra usage disabled' }}
            </span>
          </div>
          <p class="metric-meta">
            Independent purchased credit balance; plan resets never clear credits.
          </p>
        </article>
      </section>

      <section v-if="state.data.storage" class="ui-card quota-card" aria-labelledby="storage-heading">
        <div class="section-head">
          <div>
            <h2 id="storage-heading" class="section-heading">File Storage</h2>
            <p class="section-sub">Account storage allocation reported by <span class="mono">/v1/me/usage</span>.</p>
          </div>
          <span class="status-pill">
            <HardDrive :size="14" :stroke-width="1.75" aria-hidden="true" />
            <span class="tabular">{{ storagePercentUsed }}% used</span>
          </span>
        </div>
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
      </section>

      <section
        v-if="state.data.reset_cards || (state.data.meters && state.data.meters.length > 0)"
        aria-labelledby="additional-balances-heading"
      >
        <div class="section-head">
          <div>
            <h2 id="additional-balances-heading" class="section-heading">Reset Cards &amp; Resource Meters</h2>
            <p class="section-sub">Additional live balances attached to your account.</p>
          </div>
        </div>

        <div class="grouped-list">
          <div v-if="state.data.reset_cards" class="list-row">
            <div class="list-row-main">
              <p class="list-row-title">Reset Cards</p>
              <p class="list-row-sub">Available reset cards applicable to eligible quota windows.</p>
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
              <p class="list-row-sub">Dedicated resource meter balance</p>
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
