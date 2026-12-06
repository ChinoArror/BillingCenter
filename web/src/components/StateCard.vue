<script setup lang="ts">
import { computed } from 'vue';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Clock,
  Inbox,
  Lock,
  LogIn,
  RefreshCw,
  ShieldAlert,
} from '@lucide/vue';
import type { ResourceState } from '../lib/api-types';
import { BILLING_LOGIN_URL } from '../lib/billing-api';

const props = defineProps<{
  state?: ResourceState<unknown>;
  mode?: 'empty';
  endpoint?: string;
  loginUrl?: string;
  title?: string;
  description?: string;
  docHref?: string;
  docLabel?: string;
  retrying?: boolean;
}>();

const emit = defineEmits<{
  retry: [];
}>();

const resolvedLoginUrl = computed(() => props.loginUrl || BILLING_LOGIN_URL);

const resolvedKind = computed(() => {
  if (props.mode === 'empty') return 'empty';
  return props.state?.kind ?? 'empty';
});

const heading = computed(() => {
  if (props.title) return props.title;
  switch (resolvedKind.value) {
    case 'loading':
      return 'Loading…';
    case 'unauthenticated':
      return 'Sign in to view your account data';
    case 'forbidden':
      return 'Access restricted';
    case 'not_enabled':
      return 'Not available yet';
    case 'unavailable':
      return 'Service temporarily unavailable';
    case 'error':
      return 'Unable to load this section';
    default:
      return 'Nothing to show yet';
  }
});

const body = computed(() => {
  if (props.description) return props.description;
  if (props.state && 'message' in props.state) return props.state.message;
  return 'There is nothing here yet.';
});



const requestId = computed(() => {
  if (!props.state || !('requestId' in props.state) || !props.state.requestId) return null;
  return props.state.requestId;
});

const retryAfter = computed(() => {
  if (!props.state || props.state.kind !== 'unavailable' || !props.state.retryAfter) return null;
  return props.state.retryAfter;
});
</script>

<template>
  <section
    class="state-card"
    :role="resolvedKind === 'error' || resolvedKind === 'unavailable' || resolvedKind === 'forbidden' ? 'alert' : 'status'"
    aria-live="polite"
  >
    <div v-if="resolvedKind === 'loading'" class="skeleton-stack">
      <div class="state-card-head">
        <div class="state-icon" aria-hidden="true">
          <RefreshCw :size="18" :stroke-width="1.75" class="spin-icon" />
        </div>
        <div>
          <h3 class="state-title">{{ heading }}</h3>
          <p class="state-body">This usually takes a moment.</p>
        </div>
      </div>
      <div class="skeleton-bar skeleton-bar--wide" aria-hidden="true" />
      <div class="skeleton-bar skeleton-bar--short" aria-hidden="true" />
    </div>

    <template v-else>
      <div class="state-card-head">
        <div
          class="state-icon"
          :class="{
            'state-icon--warning':
              resolvedKind === 'not_enabled' ||
              resolvedKind === 'unavailable' ||
              resolvedKind === 'forbidden',
            'state-icon--danger': resolvedKind === 'error',
          }"
          aria-hidden="true"
        >
          <Lock v-if="resolvedKind === 'unauthenticated'" :size="18" :stroke-width="1.75" />
          <ShieldAlert v-else-if="resolvedKind === 'forbidden'" :size="18" :stroke-width="1.75" />
          <Clock v-else-if="resolvedKind === 'not_enabled'" :size="18" :stroke-width="1.75" />
          <AlertTriangle v-else-if="resolvedKind === 'unavailable'" :size="18" :stroke-width="1.75" />
          <AlertCircle v-else-if="resolvedKind === 'error'" :size="18" :stroke-width="1.75" />
          <Inbox v-else :size="18" :stroke-width="1.75" />
        </div>
        <div>
          <h3 class="state-title">{{ heading }}</h3>
          <p class="state-body">{{ body }}</p>
        </div>
      </div>

      <div v-if="retryAfter || requestId" class="state-meta-row">
        <span v-if="retryAfter" class="status-pill">Try again in {{ retryAfter }} seconds</span>
        <span v-if="requestId" class="status-pill mono">Reference {{ requestId }}</span>
      </div>

      <div class="state-actions">
        <a
          v-if="resolvedKind === 'unauthenticated'"
          class="ui-button-primary"
          :href="resolvedLoginUrl"
        >
          <LogIn :size="16" :stroke-width="1.75" aria-hidden="true" />
          <span>Sign in with Aryuki Account</span>
        </a>

        <button
          v-if="resolvedKind !== 'empty'"
          type="button"
          class="ui-button-secondary"
          :disabled="retrying"
          @click="emit('retry')"
        >
          <RefreshCw :size="15" :stroke-width="1.75" :class="{ 'spin-icon': retrying }" aria-hidden="true" />
          <span>Retry</span>
        </button>

        <a v-if="docHref" class="ui-button-secondary" :href="docHref">
          <BookOpen :size="15" :stroke-width="1.75" aria-hidden="true" />
          <span>{{ docLabel || 'Read documentation' }}</span>
        </a>
      </div>
    </template>
  </section>
</template>
