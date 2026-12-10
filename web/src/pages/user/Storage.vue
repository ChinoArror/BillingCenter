<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { HardDrive } from '@lucide/vue';
import { useResource } from '../../lib/resource';
import { bytes } from '../../lib/format';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';

defineProps<{ base: string; uuid: string }>();
type Usage = { storage?: { used_bytes: number; reserved_bytes?: number; limit_bytes: number; available_bytes?: number; overage_bytes?: number } };
const usage = useResource<Usage>(() => '/v1/me/usage');
const storage = computed(() => usage.data.value?.storage ?? null);
const percent = computed(() => storage.value && storage.value.limit_bytes > 0 ? Math.min(100, Math.round(storage.value.used_bytes / storage.value.limit_bytes * 100)) : 0);
onMounted(usage.load);
</script>

<template>
  <PageHeader title="Storage" description="Space used by files you keep in Aryuki Apps that store files with Billing." docs="/user/docs/en/usage.html#storage" />
  <StateView :state="usage.state.value" :error="usage.error.value" :has-data="!!usage.data.value" label="storage" @retry="usage.load">
    <EmptyState v-if="!storage || storage.limit_bytes <= 0" :icon="HardDrive" title="No storage included" description="Storage becomes available when an App you use includes it or you receive extra capacity. Files you already keep are never deleted because of this page." />
    <article v-else class="value-card">
      <h2><HardDrive :size="16" aria-hidden="true" />File storage</h2>
      <span class="value-big">{{ bytes(storage.used_bytes) }} <small style="font-size:var(--text-md);color:var(--text-2)">of {{ bytes(storage.limit_bytes) }} used</small></span>
      <div class="meter" :data-tone="percent >= 90 ? 'danger' : percent >= 80 ? 'warning' : undefined" role="meter" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100" aria-label="Storage used"><span :style="{ width: percent + '%' }" /></div>
      <dl class="kv">
        <dt>Available</dt><dd>{{ bytes(storage.available_bytes ?? Math.max(0, storage.limit_bytes - storage.used_bytes)) }}</dd>
        <dt>Reserved by uploads in progress</dt><dd>{{ bytes(storage.reserved_bytes ?? 0) }}</dd>
        <template v-if="storage.overage_bytes"><dt>Over your limit</dt><dd style="color:var(--danger)">{{ bytes(storage.overage_bytes) }} — remove files or add capacity to upload again</dd></template>
      </dl>
    </article>
  </StateView>
</template>
