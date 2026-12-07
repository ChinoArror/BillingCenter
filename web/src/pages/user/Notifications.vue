<script setup lang="ts">
import PageHeader from '../../components/ui/PageHeader.vue';
import NotificationInbox from '../../components/NotificationInbox.vue';
const props = defineProps<{ base: string; uuid: string }>();
</script>

<template>
  <PageHeader title="Notifications" description="Payment receipts, usage and storage alerts, and announcements from Apps you use." />
  <NotificationInbox :settings-href="props.base + '/settings'" />
</template>
