<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { CreditCard, Moon, Shield, Sun } from 'lucide-vue-next';
import { Button } from '@astryx-vue/core/Button';
import { TextInput } from '@astryx-vue/core/TextInput';
import { Dialog, DialogHeader } from '@astryx-vue/core/Dialog';
import { Table, type TableColumn } from '@astryx-vue/core/Table';
import { SideNav, SideNavItem } from '@astryx-vue/core/SideNav';
import { Tab, TabList } from '@astryx-vue/core/TabList';
import { ENTITLEMENT_ROWS, NAV_ITEMS, QUOTA_SNAPSHOT, type EntitlementRow, type NavSection } from './shared-data';

const theme = ref<'light' | 'dark'>('light');
const activeNav = ref<NavSection>('overview');
const activeTab = ref<string>('all');
const query = ref('');
const dialogOpen = ref(false);
const lastAction = ref('No retirement action submitted.');

function applyTheme(mode: 'light' | 'dark') {
  theme.value = mode;
  document.documentElement.dataset.theme = mode;
  document.documentElement.dataset.astryxColorMode = mode;
  try {
    localStorage.setItem('auth_center_theme', mode);
  } catch {
    // ignore storage errors
  }
}

onMounted(() => {
  const current = document.documentElement.dataset.astryxColorMode || document.documentElement.dataset.theme;
  applyTheme(current === 'dark' ? 'dark' : 'light');
});

const columns: TableColumn<EntitlementRow>[] = [
  { key: 'appName', header: 'Application' },
  { key: 'accessModel', header: 'Access Model' },
  { key: 'source', header: 'Source' },
  { key: 'status', header: 'Status' },
  { key: 'detail', header: 'Details' },
];

const filteredRows = computed(() => {
  const q = query.value.trim().toLowerCase();
  return ENTITLEMENT_ROWS.filter((row) => {
    if (activeTab.value !== 'all' && row.accessModel !== activeTab.value) return false;
    if (!q) return true;
    return row.appName.toLowerCase().includes(q) || row.detail.toLowerCase().includes(q);
  });
});

function confirmRetirement() {
  lastAction.value = 'Scheduled 15-day retirement grace window (local simulation).';
  dialogOpen.value = false;
}
</script>

<template>
  <div class="ax-shell" data-testid="astryx-shell">
    <div class="ax-nav-desktop">
      <SideNav label="Primary billing navigation">
        <template #header>
          <div class="ax-brand">
            <span class="ax-brand-mark" aria-hidden="true"><Shield :size="18" /></span>
            <span class="ax-brand-title">Aryuki Billing</span>
          </div>
        </template>
        <SideNavItem
          v-for="item in NAV_ITEMS"
          :key="item.id"
          :label="item.label"
          :is-selected="activeNav === item.id"
          @click="activeNav = item.id"
        />
      </SideNav>
    </div>

    <div class="ax-nav-mobile" role="navigation" aria-label="Mobile billing navigation">
      <TabList :value="activeNav" overflow="auto" @update:value="activeNav = $event as NavSection">
        <Tab v-for="item in NAV_ITEMS" :key="item.id" :value="item.id" :label="item.label" />
      </TabList>
    </div>

    <main class="ax-main">
      <header class="ax-topbar">
        <div>
          <h1 class="ax-title">Usage &amp; Entitlements</h1>
          <p class="ax-sub">@astryx-vue/core 0.43.1 + @astryx-vue/themes neutral.css</p>
        </div>
        <div class="ax-actions">
          <Button
            :label="theme === 'dark' ? 'Light' : 'Dark'"
            variant="secondary"
            :icon="theme === 'dark' ? Sun : Moon"
            @click="applyTheme(theme === 'dark' ? 'light' : 'dark')"
          />
          <Button
            label="Preview Retirement"
            variant="primary"
            :icon="CreditCard"
            data-testid="open-dialog-btn"
            @click="dialogOpen = true"
          />
        </div>
      </header>

      <section class="ax-quota-strip" aria-label="Quota summary">
        <div class="ax-panel">
          <p class="ax-quota-label">5-Hour Plan Window</p>
          <p class="ax-quota-val">{{ QUOTA_SNAPSHOT.fiveHourRemainingPct }}% remaining</p>
          <p class="ax-quota-meta">Resets {{ QUOTA_SNAPSHOT.fiveHourResetUtc }}</p>
        </div>
        <div class="ax-panel">
          <p class="ax-quota-label">7-Day Plan Window</p>
          <p class="ax-quota-val">{{ QUOTA_SNAPSHOT.weeklyRemainingPct }}% remaining</p>
          <p class="ax-quota-meta">Resets {{ QUOTA_SNAPSHOT.weeklyResetUtc }}</p>
        </div>
        <div class="ax-panel">
          <p class="ax-quota-label">Extra AI Credits (Separate)</p>
          <p class="ax-quota-val">{{ QUOTA_SNAPSHOT.extraCreditsAvailable }}</p>
          <p class="ax-quota-meta">Independent purchased balance</p>
        </div>
      </section>

      <div class="ax-toolbar">
        <div class="ax-search-box">
          <TextInput
            v-model="query"
            label="Filter apps or grants"
            placeholder="Search app name or status..."
            has-clear
          />
        </div>
        <TabList :value="activeTab" has-divider @update:value="activeTab = $event">
          <Tab value="all" label="All" />
          <Tab value="lifetime" label="Lifetime" />
          <Tab value="subscription" label="Subscription" />
        </TabList>
      </div>

      <div class="ax-table-scroll">
        <Table
          :data="filteredRows"
          :columns="columns"
          id-key="id"
          label="Entitlements table"
          has-hover
        />
      </div>

      <p class="ax-quota-meta" style="margin-top: 12px" role="status" aria-live="polite">
        {{ lastAction }}
      </p>
    </main>

    <Dialog
      :is-open="dialogOpen"
      purpose="info"
      :width="480"
      @open-change="dialogOpen = $event"
    >
      <DialogHeader
        title="Confirm Product Retirement"
        subtitle="15-day Stripe archival grace window"
        has-close-button
        has-divider
      />
      <p class="ax-dialog-body">
        This hides Legacy Exporter from Store immediately and starts the 15-day Stripe archival grace window.
        Existing permanent buyer grants remain intact.
      </p>
      <div class="ax-dialog-actions">
        <Button label="Cancel" variant="secondary" @click="dialogOpen = false" />
        <Button label="Schedule Retirement" variant="destructive" @click="confirmRetirement" />
      </div>
    </Dialog>
  </div>
</template>

<style>
/* Bridge AuthCenter primary blue onto @astryx-vue/themes neutral tokens */
@layer astryx.overrides {
  [data-astryx-theme='neutral'] {
    --astryx-color-accent: light-dark(#1677ff, #2f81ff);
    --astryx-color-on-accent: #ffffff;
    --astryx-color-background-body: light-dark(#f5f5f5, #0b0b0c);
    --astryx-color-background-surface: light-dark(#ffffff, #141416);
    --astryx-color-background-card: light-dark(#ffffff, #141416);
    --astryx-color-background-muted: light-dark(#f8f8f8, #1a1b1e);
  }
}

*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  min-height: 100%;
  background: var(--astryx-color-background-body);
  color: var(--astryx-color-text-primary);
  font-family: var(--astryx-font-family-body);
}

.ax-shell {
  min-height: 100dvh;
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr);
}
.ax-nav-desktop {
  border-right: 1px solid var(--astryx-color-border);
  background: var(--astryx-color-background-surface);
}
.ax-nav-mobile {
  display: none;
  border-bottom: 1px solid var(--astryx-color-border);
  background: var(--astryx-color-background-surface);
  padding: 6px 12px;
}
.ax-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 6px;
}
.ax-brand-mark {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--astryx-color-accent) 14%, transparent);
  color: var(--astryx-color-accent);
}
.ax-brand-title {
  font-size: 15px;
  font-weight: 700;
}
.ax-main {
  min-width: 0;
  padding: 24px clamp(14px, 3vw, 32px) 48px;
  max-width: 1080px;
  width: 100%;
  margin: 0 auto;
}
.ax-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 20px;
}
.ax-title {
  margin: 0;
  font-size: clamp(20px, 3vw, 26px);
  line-height: 1.25;
}
.ax-sub {
  margin: 4px 0 0;
  font-size: 14px;
  color: var(--astryx-color-text-secondary);
}
.ax-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.ax-quota-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 20px;
}
.ax-panel {
  background: var(--astryx-color-background-card);
  border: 1px solid var(--astryx-color-border);
  border-radius: var(--astryx-radius-container);
  padding: 16px;
}
.ax-quota-label {
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--astryx-color-text-secondary);
}
.ax-quota-val {
  margin: 0 0 4px;
  font-size: 22px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.ax-quota-meta {
  margin: 0;
  font-size: 12px;
  color: var(--astryx-color-text-secondary);
  font-variant-numeric: tabular-nums;
}
.ax-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.ax-search-box {
  flex: 1 1 220px;
  max-width: 340px;
  min-width: 0;
}
.ax-table-scroll {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--astryx-color-border);
  border-radius: var(--astryx-radius-container);
  background: var(--astryx-color-background-card);
}
.ax-dialog-body {
  margin: 14px 0 18px;
  font-size: 14px;
  color: var(--astryx-color-text-secondary);
  line-height: 1.5;
}
.ax-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 760px) {
  .ax-shell {
    grid-template-columns: minmax(0, 1fr);
  }
  .ax-nav-desktop {
    display: none;
  }
  .ax-nav-mobile {
    display: block;
  }
  .ax-quota-strip {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 380px) {
  .ax-main {
    padding: 16px 12px 36px;
  }
}
</style>
