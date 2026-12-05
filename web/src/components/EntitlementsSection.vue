<script setup lang="ts">
import { computed, ref } from 'vue';
import type { EntitlementsResponse, ResourceState } from '../lib/api-types';
import { BILLING_ENDPOINTS, formatDateTime } from '../lib/billing-api';
import StateCard from './StateCard.vue';

const props = defineProps<{
  state: ResourceState<EntitlementsResponse>;
  retrying: boolean;
  loginUrl?: string;
}>();

const emit = defineEmits<{
  retry: [];
}>();

type FilterTab = 'all' | 'active' | 'permanent' | 'inactive';

const FILTER_TABS: Array<{ id: FilterTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'permanent', label: 'Permanent' },
  { id: 'inactive', label: 'Inactive' },
];

const activeTab = ref<FilterTab>('all');
const query = ref('');

const filteredItems = computed(() => {
  if (props.state.kind !== 'ready') return [];
  const q = query.value.trim().toLowerCase();
  return props.state.data.items.filter((item) => {
    if (activeTab.value === 'active' && !item.access) return false;
    if (activeTab.value === 'permanent' && item.permanent !== true) return false;
    if (activeTab.value === 'inactive' && item.access) return false;
    if (!q) return true;
    return (
      item.app_id.toLowerCase().includes(q) ||
      (item.app_name?.toLowerCase().includes(q) ?? false) ||
      (item.source?.toLowerCase().includes(q) ?? false) ||
      (item.access_model?.toLowerCase().includes(q) ?? false)
    );
  });
});

function handleTabKeydown(event: KeyboardEvent, index: number) {
  let nextIndex = index;
  if (event.key === 'ArrowRight') nextIndex = (index + 1) % FILTER_TABS.length;
  else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + FILTER_TABS.length) % FILTER_TABS.length;
  else if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = FILTER_TABS.length - 1;
  else return;

  event.preventDefault();
  activeTab.value = FILTER_TABS[nextIndex].id;
  const tablist = (event.currentTarget as HTMLElement)?.parentElement;
  const nextEl = tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex];
  nextEl?.focus();
}
</script>

<template>
  <div class="section-stack">
    <StateCard
      v-if="state.kind !== 'ready'"
      :state="state"
      :endpoint="BILLING_ENDPOINTS.entitlements"
      :login-url="loginUrl"
      :retrying="retrying"
      doc-href="/user/docs/payments.html"
      doc-label="Entitlements & apps guide"
      @retry="emit('retry')"
    />

    <StateCard
      v-else-if="state.data.items.length === 0"
      mode="empty"
      :endpoint="BILLING_ENDPOINTS.entitlements"
      title="No app entitlements on this account"
      description="Your account currently has no active or historical app entitlements returned by /v1/me/entitlements."
      doc-href="/user/docs/payments.html"
      doc-label="Learn how app access works"
    />

    <template v-else>
      <div class="toolbar">
        <div class="field">
          <label for="entitlements-search">Filter apps or grants</label>
          <input
            id="entitlements-search"
            v-model="query"
            type="search"
            class="ui-input"
            placeholder="Search by app ID, name, or source…"
          />
        </div>

        <div class="segmented-tabs" role="tablist" aria-label="Filter entitlements">
          <button
            v-for="(tab, index) in FILTER_TABS"
            :key="tab.id"
            type="button"
            role="tab"
            class="segmented-tab"
            :aria-selected="activeTab === tab.id"
            :tabindex="activeTab === tab.id ? 0 : -1"
            @click="activeTab = tab.id"
            @keydown="handleTabKeydown($event, index)"
          >
            {{ tab.label }}
          </button>
        </div>
      </div>

      <div class="table-wrap" tabindex="0" aria-label="App entitlements table">
        <table class="data-table">
          <thead>
            <tr>
              <th scope="col">Application</th>
              <th scope="col">Access</th>
              <th scope="col">Model</th>
              <th scope="col">Source</th>
              <th scope="col">Validity</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in filteredItems" :key="item.id">
              <td>
                <strong>{{ item.app_name || item.app_id }}</strong>
                <div v-if="item.app_name" class="metric-meta mono">{{ item.app_id }}</div>
              </td>
              <td>
                <span
                  class="status-pill"
                  :class="item.access ? 'status-pill--success' : 'status-pill--danger'"
                >
                  {{ item.access ? 'Granted' : 'Inactive' }}
                </span>
              </td>
              <td>{{ item.access_model || '—' }}</td>
              <td>{{ item.source || '—' }}</td>
              <td class="tabular">
                <template v-if="item.permanent === true">Permanent grant</template>
                <template v-else-if="item.valid_until">{{ formatDateTime(item.valid_until) }}</template>
                <template v-else>{{ item.status || 'Active window' }}</template>
              </td>
            </tr>
            <tr v-if="filteredItems.length === 0">
              <td colspan="5">No entitlements match the current filter.</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>
