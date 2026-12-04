<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { CreditCard, Moon, Shield, Sun, X } from 'lucide-vue-next';
import { ENTITLEMENT_ROWS, NAV_ITEMS, QUOTA_SNAPSHOT, type NavSection } from './shared-data';

const theme = ref<'light' | 'dark'>('light');
const activeNav = ref<NavSection>('overview');
const activeTab = ref<'all' | 'lifetime' | 'subscription'>('all');
const query = ref('');
const dialogRef = ref<HTMLDialogElement | null>(null);
const lastAction = ref('No retirement action submitted.');

function applyTheme(mode: 'light' | 'dark') {
  theme.value = mode;
  document.documentElement.dataset.theme = mode;
  try {
    localStorage.setItem('auth_center_theme', mode);
  } catch {
    // ignore storage errors
  }
}

onMounted(() => {
  const current = document.documentElement.dataset.theme;
  theme.value = current === 'dark' ? 'dark' : 'light';
  const dlg = dialogRef.value;
  if (dlg && !('closedBy' in HTMLDialogElement.prototype)) {
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    dlg.addEventListener('pointerdown', (e) => { pressedOutside = isOutside(e); });
    dlg.addEventListener('pointerup', (e) => { if (pressedOutside && isOutside(e)) dlg.close(''); });
  }
});

const filteredRows = computed(() => {
  const q = query.value.trim().toLowerCase();
  return ENTITLEMENT_ROWS.filter((row) => {
    if (activeTab.value !== 'all' && row.accessModel !== activeTab.value) return false;
    if (!q) return true;
    return row.appName.toLowerCase().includes(q) || row.detail.toLowerCase().includes(q);
  });
});

function openDialog() {
  dialogRef.value?.showModal();
}

function handleDialogClose() {
  const dlg = dialogRef.value;
  if (!dlg) return;
  if (dlg.returnValue === 'confirm') {
    lastAction.value = 'Scheduled 15-day retirement grace window (local simulation).';
  }
  dlg.returnValue = '';
}
</script>

<template>
  <div class="shell" data-testid="baseline-shell">
    <aside class="sidebar">
      <div class="brand-row">
        <div class="brand-mark" aria-hidden="true">
          <Shield :size="18" />
        </div>
        <p class="brand-title">Aryuki Billing</p>
      </div>
      <nav class="nav-list" aria-label="Primary billing navigation">
        <button
          v-for="item in NAV_ITEMS"
          :key="item.id"
          type="button"
          class="nav-btn"
          :aria-current="activeNav === item.id ? 'page' : undefined"
          @click="activeNav = item.id"
        >
          {{ item.label }}
        </button>
      </nav>
    </aside>

    <main class="main-area">
      <header class="topbar">
        <div>
          <h1 class="page-title">Usage &amp; Entitlements</h1>
          <p class="page-sub">AuthCenter semantic token baseline · Vue 3 + native HTML dialog</p>
        </div>
        <div class="actions-row">
          <div class="theme-toggle" role="group" aria-label="Color theme">
            <button
              type="button"
              class="theme-btn"
              :aria-pressed="theme === 'light'"
              aria-label="Switch to light mode"
              @click="applyTheme('light')"
            >
              <Sun :size="15" />
              <span class="theme-label">Light</span>
            </button>
            <button
              type="button"
              class="theme-btn"
              :aria-pressed="theme === 'dark'"
              aria-label="Switch to dark mode"
              @click="applyTheme('dark')"
            >
              <Moon :size="15" />
              <span class="theme-label">Dark</span>
            </button>
          </div>
          <button
            type="button"
            class="btn btn-primary"
            data-testid="open-dialog-btn"
            @click="openDialog"
          >
            <CreditCard :size="16" />
            <span>Preview Retirement</span>
          </button>
        </div>
      </header>

      <section class="quota-strip" aria-label="Quota summary">
        <div class="panel">
          <p class="quota-label">5-Hour Plan Window</p>
          <p class="quota-val tabular">{{ QUOTA_SNAPSHOT.fiveHourRemainingPct }}% remaining</p>
          <p class="quota-meta tabular">Resets {{ QUOTA_SNAPSHOT.fiveHourResetUtc }}</p>
        </div>
        <div class="panel">
          <p class="quota-label">7-Day Plan Window</p>
          <p class="quota-val tabular">{{ QUOTA_SNAPSHOT.weeklyRemainingPct }}% remaining</p>
          <p class="quota-meta tabular">Resets {{ QUOTA_SNAPSHOT.weeklyResetUtc }}</p>
        </div>
        <div class="panel">
          <p class="quota-label">Extra AI Credits (Separate)</p>
          <p class="quota-val tabular">{{ QUOTA_SNAPSHOT.extraCreditsAvailable }}</p>
          <p class="quota-meta">Independent purchased balance</p>
        </div>
      </section>

      <div class="toolbar">
        <div class="field">
          <label for="baseline-filter">Filter apps or grants</label>
          <input
            id="baseline-filter"
            v-model="query"
            type="search"
            class="text-input"
            placeholder="Search app name or status..."
          />
        </div>
        <div class="tabs" role="tablist" aria-label="Filter by access model">
          <button
            v-for="tab in (['all', 'lifetime', 'subscription'] as const)"
            :key="tab"
            type="button"
            role="tab"
            class="tab-btn"
            :aria-selected="activeTab === tab"
            @click="activeTab = tab"
          >
            {{ tab === 'all' ? 'All' : tab === 'lifetime' ? 'Lifetime' : 'Subscription' }}
          </button>
        </div>
      </div>

      <div class="table-wrap" tabindex="0" aria-label="Entitlements table">
        <table class="data-table">
          <thead>
            <tr>
              <th scope="col">Application</th>
              <th scope="col">Access Model</th>
              <th scope="col">Source</th>
              <th scope="col">Status</th>
              <th scope="col">Details</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in filteredRows" :key="row.id">
              <td><strong>{{ row.appName }}</strong></td>
              <td>{{ row.accessModel }}</td>
              <td>{{ row.source }}</td>
              <td><span class="status-badge">{{ row.status }}</span></td>
              <td>{{ row.detail }}</td>
            </tr>
            <tr v-if="filteredRows.length === 0">
              <td colspan="5">No matching entitlements.</td>
            </tr>
          </tbody>
        </table>
      </div>

      <p class="quota-meta" style="margin-top: 12px" role="status" aria-live="polite">
        {{ lastAction }}
      </p>
    </main>

    <dialog
      ref="dialogRef"
      class="ac-dialog"
      closedby="any"
      aria-labelledby="baseline-dialog-title"
      @close="handleDialogClose"
    >
      <div class="dialog-inner">
        <div class="dialog-head">
          <h2 id="baseline-dialog-title">Confirm Product Retirement</h2>
          <button
            type="button"
            class="icon-close"
            aria-label="Close dialog"
            @click="dialogRef?.close('')"
          >
            <X :size="16" />
          </button>
        </div>
        <p class="page-sub" style="margin: 0">
          This hides Legacy Exporter from Store immediately and starts the 15-day Stripe archival grace window.
          Existing permanent buyer grants remain intact.
        </p>
        <form method="dialog" class="dialog-actions">
          <button type="submit" value="cancel" class="btn btn-secondary" autofocus>Cancel</button>
          <button type="submit" value="confirm" class="btn btn-danger">Schedule Retirement</button>
        </form>
      </div>
    </dialog>
  </div>
</template>
