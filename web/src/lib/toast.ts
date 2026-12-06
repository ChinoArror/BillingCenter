import { reactive } from 'vue';

// Lightweight feedback: one short message, about three seconds, announced politely.
export type Toast = { id: number; message: string; tone: 'success' | 'error' | 'info' };
export const toasts = reactive<Toast[]>([]);
let next = 1;

export function toast(message: string, tone: Toast['tone'] = 'success', ms = 3000) {
  const id = next++;
  toasts.push({ id, message, tone });
  while (toasts.length > 3) toasts.shift();
  window.setTimeout(() => dismissToast(id), tone === 'error' ? Math.max(ms, 5000) : ms);
  return id;
}

export function dismissToast(id: number) {
  const index = toasts.findIndex((item) => item.id === id);
  if (index >= 0) toasts.splice(index, 1);
}
