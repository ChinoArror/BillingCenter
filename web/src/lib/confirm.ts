import { reactive } from 'vue';

// Promise-based replacements for window.confirm / window.prompt, rendered by UiConfirm.vue as a modal
// dialog (focus trap, Escape, focus restore). askReason also collects an audit reason (3–300 characters).
export type ConfirmRequest = {
  id: number; title: string; message: string; confirmLabel: string; tone?: 'danger';
  reason: boolean; reasonLabel: string; resolve: (value: string | null) => void; done?: boolean;
};
type Options = { title?: string; confirmLabel?: string; tone?: 'danger'; reasonLabel?: string };
export const confirmQueue = reactive<ConfirmRequest[]>([]);
let next = 1;

function enqueue(message: string, options: Options, reason: boolean) {
  return new Promise<string | null>((resolve) => {
    confirmQueue.push({ id: next++, message, title: options.title || 'Are you sure?', confirmLabel: options.confirmLabel || 'Continue',
      tone: options.tone, reason, reasonLabel: options.reasonLabel || 'Audit reason', resolve });
  });
}
export async function askConfirm(message: string, options: Options = {}) { return (await enqueue(message, options, false)) !== null; }
export function askReason(message: string, options: Options = {}) { return enqueue(message, options, true); }
export function settleConfirm(id: number, value: string | null) {
  const index = confirmQueue.findIndex((item) => item.id === id);
  if (index < 0) return;
  const [request] = confirmQueue.splice(index, 1);
  request.resolve(value);
}
