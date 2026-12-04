export type NavSection = 'overview' | 'entitlements' | 'store' | 'admin';

export interface EntitlementRow extends Record<string, unknown> {
  id: string;
  appName: string;
  accessModel: 'free' | 'lifetime' | 'subscription' | 'restricted';
  source: 'purchase' | 'registration_gift' | 'admin_gift' | 'system';
  status: 'Active' | 'Pending Retirement' | 'Sync Required';
  detail: string;
}

export const NAV_ITEMS: ReadonlyArray<{ id: NavSection; label: string }> = [
  { id: 'overview', label: 'Usage & Credits' },
  { id: 'entitlements', label: 'My Apps' },
  { id: 'store', label: 'Store' },
  { id: 'admin', label: 'Admin Catalog' },
];

export const QUOTA_SNAPSHOT = {
  fiveHourRemainingPct: 74,
  fiveHourResetUtc: '2026-12-05 06:30 UTC',
  weeklyRemainingPct: 86,
  weeklyResetUtc: '2026-12-11 01:30 UTC',
  extraCreditsAvailable: '12,450 Credits',
} as const;

export const ENTITLEMENT_ROWS: ReadonlyArray<EntitlementRow> = [
  {
    id: 'ent_01',
    appName: 'Aryuki Billing (system)',
    accessModel: 'free',
    source: 'system',
    status: 'Active',
    detail: 'System App — no commercial gate',
  },
  {
    id: 'ent_02',
    appName: 'Studio Canvas',
    accessModel: 'lifetime',
    source: 'purchase',
    status: 'Active',
    detail: 'Permanent grant · generation #1',
  },
  {
    id: 'ent_03',
    appName: 'AI Workspace Pro',
    accessModel: 'subscription',
    source: 'registration_gift',
    status: 'Active',
    detail: '5h & 7d fixed windows active',
  },
  {
    id: 'ent_04',
    appName: 'Legacy Exporter',
    accessModel: 'lifetime',
    source: 'admin_gift',
    status: 'Pending Retirement',
    detail: 'Hidden from Store · 15d grace window',
  },
];
