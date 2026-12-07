<script setup lang="ts">
import PageHeader from '../../components/ui/PageHeader.vue';
import NotificationInbox from '../../components/NotificationInbox.vue';
</script>

<template>
  <PageHeader title="Notifications" description="Operator notices about Billing: delivery problems, reconciliation alerts and system announcements." />
  <NotificationInbox admin />
</template>
