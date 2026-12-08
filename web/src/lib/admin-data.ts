import { adminGet } from './admin-api';
import type { RegistryApp } from '../components/ui/AppPicker.vue';

// Small per-page caches for reference data used by pickers. Call invalidate() after a mutation that changes them.
const cache = new Map<string, Promise<unknown>>();
function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  if (!cache.has(key)) cache.set(key, load().catch(error => { cache.delete(key); throw error; }));
  return cache.get(key) as Promise<T>;
}
export function invalidate(key?: string) { if (key) cache.delete(key); else cache.clear(); }

export type AdminApp = RegistryApp & { registry_version: number; active_entitlements: number; live_products: number; pending_tasks: string[]; storage_policy_id: string | null; pending_storage_policy_id?: string | null };
export const loadApps = () => cached('apps', async () => {
  const result = await adminGet<{ items: AdminApp[] }>('/v1/admin/apps');
  if (!result.ok) throw new Error(result.code);
  return result.data.items.filter(app => app.app_id !== 'billing');
});
export type Meter = { app_id: string; meter_code: string; version: number; display_name: string; unit: string; meter_kind: string; included_quantity: number; reservation_ttl_seconds: number; state: string; updated_at: number };
export const loadMeters = () => cached('meters', async () => {
  const result = await adminGet<{ items: Meter[] }>('/v1/admin/meters');
  if (!result.ok) throw new Error(result.code);
  return result.data.items;
});
export const appName = (apps: AdminApp[] | null | undefined, id: string | null | undefined) => {
  if (!id) return '—';
  return apps?.find(app => app.app_id === id)?.display_name || id;
};
export const slugify = (value: string, max = 48) => value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
