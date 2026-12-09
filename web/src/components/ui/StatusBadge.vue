<script setup lang="ts">
import { computed } from 'vue';
// Maps business states to consistent words and colours across Billing. Unknown states stay neutral, never "success".
const props = defineProps<{ status: string | null | undefined; label?: string }>();
const map: Record<string, [string, string]> = {
  paid: ['Paid', 'success'], fulfilled: ['Fulfilled', 'success'], succeeded: ['Succeeded', 'success'], active: ['Active', 'success'], live: ['On sale', 'success'],
  applied: ['Applied', 'success'], confirmed: ['Confirmed', 'success'], enabled: ['Enabled', 'success'], pass: ['Check passed', 'success'], available: ['Available', 'success'],
  synced: ['Synced', 'success'], granted: ['Granted', 'success'],
  pending: ['Pending', 'info'], beta: ['Beta', 'beta'], v2: ['V2', 'accent'], legacy: ['Legacy', 'neutral'], open: ['Checkout open', 'warning'], unpaid: ['Not paid', 'warning'], processing: ['Processing', 'warning'], checking: ['Checking with Stripe', 'warning'],
  dispatching: ['Sending', 'warning'], review: ['Needs review', 'warning'], manual_review: ['Needs review', 'warning'], requires_action: ['Action required', 'warning'],
  partial_failure: ['Partly delivered', 'warning'], refund_pending: ['Refund pending', 'warning'], partially_refunded: ['Partly refunded', 'warning'], past_due: ['Payment overdue', 'warning'],
  incomplete: ['Awaiting payment', 'warning'], draft: ['Draft', 'neutral'], paused: ['Paused', 'neutral'], disabled: ['Disabled', 'neutral'], scheduled: ['Scheduled', 'info'],
  unknown: ['Unknown', 'warning'], held: ['Held', 'warning'], complete: ['Complete', 'neutral'], used: ['Used', 'neutral'], redeemed: ['Used', 'neutral'],
  failed: ['Failed', 'danger'], expired: ['Expired', 'neutral'], canceled: ['Cancelled', 'neutral'], cancelled: ['Cancelled', 'neutral'], refunded: ['Refunded', 'neutral'],
  revoked: ['Revoked', 'danger'], revoking: ['Revoking', 'warning'], ended: ['Ended', 'neutral'], retired: ['Retired', 'neutral'], fail: ['Failed', 'danger'], archived: ['Archived', 'neutral'], deleted: ['Deleted', 'neutral'],
  pending_retirement: ['Delisted (restorable)', 'warning'], retirement_executing: ['Retiring', 'warning'], retirement_unknown: ['Retirement needs review', 'danger'],
  no_op: ['No change', 'neutral'], not_synced: ['Not synced', 'neutral'], configuration_required: ['Setup required', 'warning'], reconciliation_required: ['Needs reconciliation', 'danger'],
  trialing: ['Trial', 'info'], won: ['Won', 'success'], lost: ['Lost', 'danger'], needs_response: ['Needs response', 'danger'], under_review: ['Under review', 'warning'],
};
const resolved = computed(() => {
  const key = (props.status ?? '').toLowerCase();
  const entry = map[key];
  return { text: props.label ?? entry?.[0] ?? (key ? key.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) : '—'), tone: entry?.[1] ?? 'neutral' };
});
</script>

<template>
  <span class="badge badge-dot" :data-tone="resolved.tone">{{ resolved.text }}</span>
</template>
