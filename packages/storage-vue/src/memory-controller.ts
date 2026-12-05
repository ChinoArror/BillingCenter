import type { UploadController, UploadItem, UploadQuota } from './types.js';

export interface MemoryController extends UploadController {
  /** Test/demo helper: patch an item and notify. */
  patch(id: string, change: Partial<UploadItem>): void;
  setQuota(quota: UploadQuota | undefined): void;
  readonly files: ReadonlyMap<string, File | undefined>;
}

/**
 * In-memory controller with no network. For examples, tests and as a reference
 * for App adapters. State transitions are driven by the caller via `patch`.
 */
export function createMemoryController(initial: UploadItem[] = []): MemoryController {
  let items: UploadItem[] = initial.slice();
  let quota: UploadQuota | undefined;
  let seq = 0;
  const listeners = new Set<() => void>();
  const files = new Map<string, File | undefined>();
  const emit = () => listeners.forEach((l) => l());
  const update = (id: string, change: Partial<UploadItem>) => {
    items = items.map((i) => (i.id === id ? { ...i, ...change } : i));
    emit();
  };
  return {
    files,
    getItems: () => items,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    enqueue(list) {
      for (const file of list) {
        const id = `mem-${++seq}`;
        files.set(id, file);
        items = [...items, { id, name: file.name, sizeBytes: file.size, transferredBytes: 0, speedBytesPerSecond: 0, state: 'idle' }];
      }
      emit();
    },
    pause: (id) => update(id, { state: 'paused', speedBytesPerSecond: 0 }),
    resume(id, file) {
      if (file) files.set(id, file);
      update(id, { state: 'uploading', requiresFile: false, errorCode: undefined });
    },
    cancel: (id) => update(id, { state: 'canceled', speedBytesPerSecond: 0 }),
    getQuota: () => quota,
    patch: update,
    setQuota(next) {
      quota = next;
      emit();
    }
  };
}
