import { reactive } from 'vue';

// Non-blocking feedback anchored to the viewport. Success clears after about three seconds; errors stay longer
// and can offer an action. Identical messages are merged instead of stacking.
export type Toast = { id: number; message: string; tone: 'success' | 'error' | 'info'; detail?: string; action?: { label: string; run: () => void } };
export const toasts = reactive<Toast[]>([]);
let next = 1;
const timers = new Map<number, number>();

export function toast(message: string, tone: Toast['tone'] = 'success', options: { ms?: number; detail?: string; action?: Toast['action']; sticky?: boolean } = {}) {
  const existing = toasts.find(item => item.message === message && item.tone === tone);
  if (existing) dismissToast(existing.id);
  const id = next++;
  toasts.push({ id, message, tone, detail: options.detail, action: options.action });
  while (toasts.length > 4) dismissToast(toasts[0].id);
  if (!options.sticky) timers.set(id, window.setTimeout(() => dismissToast(id), options.ms ?? (tone === 'error' ? 8000 : 3000)));
  return id;
}

export function dismissToast(id: number) {
  window.clearTimeout(timers.get(id));
  timers.delete(id);
  const index = toasts.findIndex(item => item.id === id);
  if (index >= 0) toasts.splice(index, 1);
}
