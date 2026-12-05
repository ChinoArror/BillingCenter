<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Check, ChevronRight, ExternalLink, Info, Save } from '@lucide/vue';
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
const busy = ref(false);
const statusMessage = ref('');
const statusError = ref(false);
const saving = ref(false);
const preferencesMessage = ref('');
const preferencesError = ref(false);
const usageEmail = ref(false);
const appReleaseEmail = ref(false);
const canUpdate = computed(() => props.preferencesState.kind==='ready' &&
  ['usage_email','app_release_email'].every(key => props.preferencesState.kind==='ready' &&
    props.preferencesState.data.rows.some(row => row.key===key)));
watch(() => props.preferencesState, state => {
  if (state.kind!=='ready') return;
  usageEmail.value=state.data.rows.find(row => row.key==='usage_email')?.value==='Enabled';
  appReleaseEmail.value=state.data.rows.find(row => row.key==='app_release_email')?.value==='Enabled';
}, {immediate:true});

async function savePreferences() {
  if (saving.value) return;
  saving.value=true;
  preferencesError.value=false;
  preferencesMessage.value='';
  try {
    const response=await fetch(BILLING_ENDPOINTS.notificationPreferences,{
      method:'PUT',credentials:'same-origin',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({usage_email:usageEmail.value,app_release_email:appReleaseEmail.value}),
    });
    if (!response.ok) throw new Error();
    preferencesMessage.value='Notification preferences saved.';
    emit('retryPreferences');
  } catch {
    preferencesError.value=true;
    preferencesMessage.value='Unable to save your preferences. Try again.';
  } finally {saving.value=false;}
}

async function markRead(id?: string) {
  if (busy.value) return;
  busy.value = true;
  statusMessage.value = '';
  statusError.value = false;
  try {
    const response = await fetch('/v1/me/notifications/read', {
      method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(id ? {id} : {all:true}),
    });
    if (!response.ok) throw new Error();
    if (selectedNotification.value) selectedNotification.value = {...selectedNotification.value, read:true};
    statusMessage.value = id ? 'Notification marked as read.' : 'All notifications marked as read.';
    window.dispatchEvent(new Event('aryuki-notifications-changed'));
    emit('retryNotifications');
  } catch {
    statusError.value = true;
    statusMessage.value = 'Unable to mark notifications as read. Try again.';
  } finally {busy.value=false;}
}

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
        </div>
        <span
          v-if="notificationsState.kind === 'ready'"
          class="status-pill tabular"
          :class="notificationsState.data.unread_count > 0 ? 'status-pill--primary' : ''"
        >
          {{ notificationsState.data.unread_count }} unread
        </span>
      </div>
      <button v-if="notificationsState.kind==='ready' && notificationsState.data.unread_count>0"
        type="button" class="ui-button-secondary" :disabled="busy" @click="markRead()">
        <Check :size="16" aria-hidden="true" /> Mark all as read
      </button>
      <p v-if="statusMessage" class="section-sub" :role="statusError ? 'alert' : 'status'">{{ statusMessage }}</p>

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
        </div>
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

      <form v-else-if="canUpdate" class="section-stack" @submit.prevent="savePreferences">
        <label class="list-row"><span>Usage alerts by email</span><input type="checkbox" v-model="usageEmail" /></label>
        <label class="list-row"><span>App announcements by email</span><input type="checkbox" v-model="appReleaseEmail" /></label>
        <div><button type="submit" class="ui-button-primary" :disabled="saving">
          <Save :size="16" aria-hidden="true" /> Save preferences
        </button></div>
      </form>
      <div v-else class="grouped-list">
        <div v-for="row in preferencesState.data.rows" :key="row.key" class="list-row">
          <div class="list-row-main">
            <p class="list-row-title">{{ row.label }}</p>
          </div>
          <div class="list-row-meta">
            <span class="status-pill">{{ row.value }}</span>
          </div>
        </div>
      </div>
      <p v-if="preferencesMessage" class="section-sub" :role="preferencesError ? 'alert' : 'status'">{{ preferencesMessage }}</p>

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
        <button v-if="selectedNotification && !selectedNotification.read" type="button" class="ui-button-secondary"
          :disabled="busy" @click="markRead(selectedNotification.id)">
          <Check :size="16" aria-hidden="true" /> Mark as read
        </button>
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
