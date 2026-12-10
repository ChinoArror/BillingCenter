<script setup lang="ts">
import { onMounted } from 'vue';
import { CheckCircle2, RefreshCw } from '@lucide/vue';
import { useResource } from '../../lib/resource';
import { dateTime, relative } from '../../lib/format';
import { personName, resolvePeople } from '../../lib/people';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';

type Data = { checked_at: string; checks: Record<string, number | null>; incomplete_gifts: Array<{ gift_id: string; target_uuid: string; state: string; updated_at: number }>;
  ai_allowance_attention?: Array<{ user_uuid: string; state: 'pending' | 'conflict'; detail: { plans?: Array<{ plan_id: string }>; last_error?: string }; updated_at: number }> };
const data = useResource<Data>(() => '/v1/admin/reconciliation');
const info: Record<string, [string, string, string]> = {
  checkout_unknown: ['Checkouts with unknown Stripe state', 'Billing couldn’t confirm whether Stripe created the checkout. The scheduled job asks Stripe again; never treat these as failed or paid.', '/dash/orders'],
  checkout_open_stale: ['Checkouts open for more than a day', 'The customer left the payment page. Stripe expires them; nothing to do unless the customer reports a charge.', '/dash/orders'],
  paid_unfulfilled: ['Paid orders not yet delivered', 'Payment is confirmed but access wasn’t granted. Usually resolved automatically within minutes; otherwise it needs manual review.', '/dash/orders'],
  stripe_events_retrying: ['Stripe events being retried', 'Webhook events that failed once and will retry with back-off.', ''],
  stripe_events_failed: ['Stripe events that failed', 'Events that used up their retries. Investigate with the developer before acting on related orders.', ''],
  refund_commands_open: ['Refunds awaiting Stripe confirmation', 'Submitted refunds whose final state isn’t known yet. Don’t issue them again.', '/dash/refunds'],
  gifts_incomplete: ['Gifts with undelivered parts', 'Retry from the Gifts page; each part is applied only once.', '/dash/gifts'],
  gift_codes_undelivered: ['Redeemed gift codes still being delivered', 'Codes that were redeemed but whose gift hasn’t been given yet; delivery retries automatically.', '/dash/gifts?tab=codes'],
  storage_over_limit: ['People over their storage limit', 'Stored data above capacity. They are told and reminded; removal starts after the deadline once a deletion order is set.', '/dash/storage'],
  storage_removals_pending: ['Files waiting for Apps to remove', 'Removal requests not completed yet; Apps see them when they next list removals for that person.', '/dash/storage'],
  quota_projection_lagging: ['Usage summaries behind by over an hour', 'Displayed usage may be stale; actual limits are still enforced.', ''],
  retirement_jobs_due: ['Product retirements due', 'Delisted products whose restore window ended and will be archived.', '/dash/prices'],
  catalog_configuration_required: ['Apps waiting for catalog setup', 'Registered Apps that need a product or plan before they can be sold.', '/dash/apps'],
  ai_allowance_pending: ['AI allowances waiting to apply', 'A plan change or subscription event is waiting for the next scheduled run, or the quota service was unavailable. Retried automatically.', ''],
  ai_allowance_conflicts: ['People with two AI allowances', 'More than one active subscription includes an allowance. Allowances are not added together; the previous allowance stays until you change the plans or one subscription ends.', '/dash/subscriptions'],
};
onMounted(async () => { await data.load(); resolvePeople([...(data.data.value?.incomplete_gifts ?? []).map(g => g.target_uuid), ...(data.data.value?.ai_allowance_attention ?? []).map(a => a.user_uuid)]); });
</script>

<template>
  <PageHeader title="Reconciliation" description="Consistency checks between Billing, Stripe and delivery. Automated jobs retry most items every five minutes; uncertain states stay uncertain until confirmed.">
    <span v-if="data.data.value" class="freshness">Checked {{ relative(data.data.value.checked_at) }}</span>
    <button type="button" class="btn btn-secondary btn-sm" :disabled="data.state.value === 'refreshing'" @click="data.load"><RefreshCw :size="14" aria-hidden="true" />Check again</button>
  </PageHeader>
  <StateView :state="data.state.value" :error="data.error.value" :has-data="!!data.data.value" label="checks" @retry="data.load">
    <div v-if="data.data.value" class="list">
      <div v-for="(value, key) in data.data.value.checks" :key="key" class="list-row">
        <span class="list-row-main"><span>{{ info[key]?.[0] ?? key }}</span><span>{{ info[key]?.[1] }}</span></span>
        <span class="list-row-side"><span v-if="value === null" class="badge" data-tone="danger">Check unavailable</span><span v-else-if="value === 0" class="badge" data-tone="success"><CheckCircle2 :size="12" aria-hidden="true" />OK</span>
          <span v-else class="badge" data-tone="warning">{{ value }}</span><a v-if="value && info[key]?.[2]" :href="info[key][2]" class="btn btn-ghost btn-sm">Open</a></span>
      </div>
    </div>
    <section v-if="data.data.value?.ai_allowance_attention?.length" class="stack-sm"><h2 style="font-size:var(--text-lg)">AI allowances needing attention</h2>
      <div class="list"><a v-for="item in data.data.value.ai_allowance_attention" :key="item.user_uuid" class="list-row" :href="'/dash/users?user=' + encodeURIComponent(item.user_uuid)"><span class="list-row-main"><span>{{ personName(item.user_uuid) }}</span><span>{{ item.state === 'conflict' ? 'Plans: ' + (item.detail.plans ?? []).map(p => p.plan_id).join(', ') : 'Waiting since ' + dateTime(item.updated_at) }}</span></span><StatusBadge :status="item.state === 'conflict' ? 'review' : 'pending'" :label="item.state === 'conflict' ? 'Needs a decision' : 'Waiting to apply'" /></a></div></section>
    <section v-if="data.data.value?.incomplete_gifts.length" class="stack-sm"><h2 style="font-size:var(--text-lg)">Gifts with undelivered parts</h2>
      <div class="list"><a v-for="gift in data.data.value.incomplete_gifts" :key="gift.gift_id" class="list-row" href="/dash/gifts"><span class="list-row-main"><span>{{ personName(gift.target_uuid) }}</span><span>Last attempt {{ dateTime(gift.updated_at) }}</span></span><StatusBadge :status="gift.state" /></a></div></section>
  </StateView>
</template>
