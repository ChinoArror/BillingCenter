<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { LayoutGrid, Search } from '@lucide/vue';
import { useResource } from '../../lib/resource';
import { accessModelLabel, dateOnly } from '../../lib/format';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import AppIdentity from '../../components/AppIdentity.vue';

defineProps<{ base: string; uuid: string }>();
type Entitlement = { entitlement_id: string | null; app_id: string; app_name: string | null; access_model: string; source: string; permanent: boolean; valid_until: number | null };
const apps = useResource<{ items: Entitlement[] }>(() => '/v1/me/entitlements');
const query = ref('');
const sources: Record<string, string> = { stripe_lifetime: 'Bought (lifetime)', stripe_subscription: 'Subscription', admin_gift: 'Gift', registration_gift: 'Registration gift',
  free: 'Free for everyone', legacy_import: 'Earlier purchase', invitation: 'Invitation' };
const grouped = computed(() => {
  const q = query.value.trim().toLowerCase();
  const map = new Map<string, { app_id: string; name: string; access_model: string; grants: Entitlement[] }>();
  for (const item of apps.data.value?.items ?? []) {
    const entry = map.get(item.app_id) ?? { app_id: item.app_id, name: item.app_name ?? item.app_id, access_model: item.access_model, grants: [] };
    entry.grants.push(item); map.set(item.app_id, entry);
  }
  return [...map.values()].filter(app => !q || app.name.toLowerCase().includes(q) || app.app_id.includes(q)).sort((a, b) => a.name.localeCompare(b.name));
});
function validity(grants: Entitlement[]) {
  if (grants.some(g => g.permanent)) return 'Yours to keep';
  if (grants.some(g => g.source === 'free')) return 'Free while the App is available';
  const until = Math.max(...grants.map(g => g.valid_until ?? 0));
  return until ? 'Access until ' + dateOnly(until) : 'Active';
}
onMounted(apps.load);
</script>

<template>
  <PageHeader title="My Apps" description="Every App you can use and how you got access. Access is checked live; it isn’t inferred from purchases alone." />
  <div class="toolbar"><label class="search"><span class="sr-only">Search your Apps</span><Search :size="16" aria-hidden="true" /><input v-model="query" class="input" type="search" placeholder="Search your Apps"></label></div>
  <StateView :state="apps.state.value" :error="apps.error.value" :has-data="!!apps.data.value" label="Apps" @retry="apps.load">
    <EmptyState v-if="!apps.data.value?.items.length" :icon="LayoutGrid" title="No Apps yet" description="Apps you buy, subscribe to or receive as a gift appear here."><a class="btn btn-primary" href="/store">Browse the store</a></EmptyState>
    <EmptyState v-else-if="!grouped.length" title="No Apps match your search" />
    <div v-else class="list">
      <div v-for="app in grouped" :key="app.app_id" class="list-row">
        <span class="grow"><AppIdentity :app-id="app.app_id" :name="app.name" :sub="accessModelLabel[app.access_model] ?? app.access_model" /></span>
        <span class="list-row-side" style="flex-wrap:wrap;justify-content:flex-end">
          <span v-for="grant in app.grants" :key="(grant.entitlement_id ?? '') + grant.source" class="badge" data-tone="accent">{{ sources[grant.source] ?? grant.source.replace(/_/g, ' ') }}</span>
          <span class="subtle-text nowrap">{{ validity(app.grants) }}</span>
        </span>
      </div>
    </div>
  </StateView>
</template>
