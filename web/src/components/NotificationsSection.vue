<script setup lang="ts">
import { computed, ref } from 'vue';
import { ChevronRight, ExternalLink, Info, SlidersHorizontal } from '@lucide/vue';
import type {
  NotificationCategory,
  NotificationItem,
  NotificationPreferencesResponse,
  NotificationsResponse,
  ResourceState,
} from '../lib/api-types';
import { BILLING_ENDPOINTS, formatDateTime } from '../lib/billing-api';
import AppDialog from './AppDialog.vue';
import StateCard from './StateCard.vue';

const props = defineProps<{
  notificationsState: ResourceState<NotificationsResponse>;
  preferencesState: ResourceState<NotificationPreferencesResponse>;
  retrying: boolean;
  loginUrl?: string;
}>();

const emit = defineEmits<{
  retryNotifications: [];
  retryPreferences: [];
}>();

type CategoryFilter = 'all' | NotificationCategory;

const CATEGORY_TABS: Array<{ id: CategoryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'billing', label: 'Billing' },
  { id: 'usage', label: 'Usage' },
  { id: 'storage', label: 'Storage' },
  { id: 'app_updates', label: 'App Updates' },
  { id: 'system', label: 'System' },
  { id: 'security', label: 'Security' },
];

const selectedCategory = ref<CategoryFilter>('all');
const selectedNotification = ref<NotificationItem | null>(null);

const filteredNotifications = computed(() => {
  if (props.notificationsState.kind !== 'ready') return [];
  if (selectedCategory.value === 'all') return props.notificationsState.data.items;
  return props.notificationsState.data.items.filter(
    (item) => item.category === selectedCategory.value,
  );
});

function categoryLabel(category: NotificationCategory): string {
  const match = CATEGORY_TABS.find((tab) => tab.id === category);
  return match ? match.label : 'General';
}

function handleTabKeydown(event: KeyboardEvent, index: number) {
  let nextIndex = index;
  if (event.key === 'ArrowRight') nextIndex = (index + 1) % CATEGORY_TABS.length;
  else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + CATEGORY_TABS.length) % CATEGORY_TABS.length;
  else if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = CATEGORY_TABS.length - 1;
  else return;

  event.preventDefault();
  selectedCategory.value = CATEGORY_TABS[nextIndex].id;
  const tablist = (event.currentTarget as HTMLElement)?.parentElement;
  const nextEl = tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex];
  nextEl?.focus();
}
</script>

<template>
  <div class="section-stack">
    <section aria-labelledby="inbox-heading">
      <div class="section-head">
        <div>
          <h2 id="inbox-heading" class="section-heading">Billing &amp; Account Inbox</h2>
          <p class="section-sub">
            Live messages from <span class="mono">GET /v1/me/notifications</span>.
          </p>
        </div>
        <span
          v-if="notificationsState.kind === 'ready'"
          class="status-pill tabular"
          :class="notificationsState.data.unread_count > 0 ? 'status-pill--primary' : ''"
        >
          {{ notificationsState.data.unread_count }} unread
        </span>
      </div>

      <StateCard
        v-if="notificationsState.kind !== 'ready'"
        :state="notificationsState"
        :endpoint="BILLING_ENDPOINTS.notifications"
        :login-url="loginUrl"
        :retrying="retrying"
        doc-href="/user/docs"
        doc-label="User documentation"
        @retry="emit('retryNotifications')"
      />

      <StateCard
        v-else-if="notificationsState.data.items.length === 0"
        mode="empty"
        :endpoint="BILLING_ENDPOINTS.notifications"
        title="No notifications yet"
        description="Billing receipts, quota alerts, storage notices, and subscribed app announcements will appear here when issued."
      />

      <div v-else class="section-stack">
        <div class="segmented-tabs" role="tablist" aria-label="Filter notifications by category">
          <button
            v-for="(tab, index) in CATEGORY_TABS"
            :key="tab.id"
            type="button"
            role="tab"
            class="segmented-tab"
            :aria-selected="selectedCategory === tab.id"
            :tabindex="selectedCategory === tab.id ? 0 : -1"
            @click="selectedCategory = tab.id"
            @keydown="handleTabKeydown($event, index)"
          >
            {{ tab.label }}
          </button>
        </div>

        <div class="grouped-list">
          <button
            v-for="item in filteredNotifications"
            :key="item.id"
            type="button"
            class="list-row list-row-btn"
            @click="selectedNotification = item"
          >
            <div class="list-row-main">
              <div class="state-meta-row">
                <span v-if="!item.read" class="unread-dot" aria-label="Unread" />
                <span class="list-row-title">{{ item.title }}</span>
              </div>
              <p v-if="item.body" class="list-row-sub">{{ item.body }}</p>
            </div>
            <div class="list-row-meta">
              <span
                class="status-pill"
                :class="item.important ? 'status-pill--warning' : ''"
              >
                {{ categoryLabel(item.category) }}
              </span>
              <span v-if="item.created_at" class="metric-meta tabular">
                {{ formatDateTime(item.created_at) }}
              </span>
              <ChevronRight :size="16" :stroke-width="1.75" aria-hidden="true" />
            </div>
          </button>

          <div v-if="filteredNotifications.length === 0" class="list-row">
            <p class="list-row-sub">No notifications in this category.</p>
          </div>
        </div>
      </div>
    </section>

    <section aria-labelledby="preferences-heading">
      <div class="section-head">
        <div>
          <h2 id="preferences-heading" class="section-heading">Notification Preferences</h2>
          <p class="section-sub">
            Live account delivery settings from <span class="mono">GET /v1/me/notification-preferences</span>.
          </p>
        </div>
        <span class="status-pill">
          <SlidersHorizontal :size="14" :stroke-width="1.75" aria-hidden="true" />
          Read-only view
        </span>
      </div>

      <StateCard
        v-if="preferencesState.kind !== 'ready'"
        :state="preferencesState"
        :endpoint="BILLING_ENDPOINTS.notificationPreferences"
        :login-url="loginUrl"
        :retrying="retrying"
        @retry="emit('retryPreferences')"
      />

      <StateCard
        v-else-if="preferencesState.data.rows.length === 0"
        mode="empty"
        :endpoint="BILLING_ENDPOINTS.notificationPreferences"
        title="No preference keys configured yet"
        description="The server returned an empty preferences record. Notification channel and threshold settings will display here once initialized."
      />

      <div v-else class="grouped-list">
        <div v-for="row in preferencesState.data.rows" :key="row.key" class="list-row">
          <div class="list-row-main">
            <p class="list-row-title">{{ row.label }}</p>
            <p class="list-row-sub mono">{{ row.key }}</p>
          </div>
          <div class="list-row-meta">
            <span class="status-pill">{{ row.value }}</span>
          </div>
        </div>
      </div>

      <div class="ui-card-subtle">
        <div class="state-meta-row">
          <Info :size="15" :stroke-width="1.75" aria-hidden="true" />
          <span class="section-sub">
            Mandatory security and core billing transaction notices remain active regardless of optional alert or announcement preferences.
          </span>
        </div>
      </div>
    </section>

    <AppDialog
      :open="selectedNotification !== null"
      :title="selectedNotification?.title ?? 'Notification details'"
      title-id="notification-detail-title"
      @close="selectedNotification = null"
    >
      <template v-if="selectedNotification">
        <div class="state-meta-row">
          <span class="status-pill status-pill--primary">
            {{ categoryLabel(selectedNotification.category) }}
          </span>
          <span v-if="selectedNotification.important" class="status-pill status-pill--warning">
            Important
          </span>
          <span class="status-pill">
            {{ selectedNotification.read ? 'Read' : 'Unread' }}
          </span>
          <span v-if="selectedNotification.created_at" class="status-pill tabular">
            {{ formatDateTime(selectedNotification.created_at) }}
          </span>
        </div>
        <p>{{ selectedNotification.body || 'No additional detail provided for this notice.' }}</p>
      </template>

      <template #actions>
        <a
          v-if="selectedNotification?.action_url"
          class="ui-button-primary"
          :href="selectedNotification.action_url"
          :rel="selectedNotification.action_url.startsWith('https://') ? 'noopener noreferrer' : undefined"
        >
          <span>Open related page</span>
          <ExternalLink :size="15" :stroke-width="1.75" aria-hidden="true" />
        </a>
        <button
          type="button"
          class="ui-button-secondary"
          autofocus
          @click="selectedNotification = null"
        >
          Close
        </button>
      </template>
    </AppDialog>
  </div>
</template>
