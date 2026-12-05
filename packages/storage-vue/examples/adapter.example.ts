/**
 * Example: thin adapter from an App-owned transfer layer (e.g. @aryuki-dev/transfer-client)
 * to the UploadController interface, plus mounting. Synthetic only; not compiled by the package build.
 */
import { createApp, h } from 'vue';
import { StorageUploader, type UploadController, type UploadItem } from '@aryuki-dev/storage-vue';
import '@aryuki-dev/storage-vue/style.css';

// Replace with your transfer-client session manager; only this shape is required.
interface TransferLike {
  list(): UploadItem[];
  onChange(cb: () => void): () => void;
  add(files: readonly File[]): Promise<void>;
  pause(id: string): Promise<void>;
  resume(id: string, file?: File): Promise<void>;
  cancel(id: string): Promise<void>;
}

export function toController(transfer: TransferLike): UploadController {
  return {
    getItems: () => transfer.list(),
    subscribe: (cb) => transfer.onChange(cb),
    enqueue: (files) => transfer.add(files),
    pause: (id) => transfer.pause(id),
    resume: (id, file) => transfer.resume(id, file),
    cancel: (id) => transfer.cancel(id)
  };
}

export function mount(el: Element, transfer: TransferLike): void {
  createApp({
    render: () =>
      h(StorageUploader, {
        controller: toController(transfer),
        maxFileSizeBytes: 100 * 1000 * 1000, // example policy only; server stays authoritative
        onError: (e: unknown, ctx: { action: string }) => console.warn('storage action failed', ctx.action, e)
      })
  }).mount(el);
}
