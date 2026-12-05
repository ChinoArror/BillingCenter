# @aryuki-dev/storage-vue

Optional Vue 3 upload queue UI for V2.4 PP. It is **decoupled** from `@aryuki-dev/transfer-client`: the App passes a typed `UploadController` (or a thin adapter). No network, storage, cookies or secrets are touched. No runtime dependencies; `vue ^3.5` is a peer.

## Use

```ts
import { StorageUploader } from '@aryuki-dev/storage-vue';
import '@aryuki-dev/storage-vue/style.css';
// <StorageUploader :controller="controller" accept="image/*" :max-file-size-bytes="..." @error="..." @rejected="..." />
```

Props: `controller` (required), `accept`, `multiple`, `disabled`, `maxFileSizeBytes` (UX hint only, server policy is authoritative), `labels` (partial override, incl. `states`). Events: `error(err, {action,id})` when a controller call rejects; `rejected(files)` for files over `maxFileSizeBytes`.

## Controller contract

```ts
interface UploadController {
  getItems(): readonly UploadItem[];
  subscribe(l: () => void): () => void;
  enqueue(files: readonly File[]): void | Promise<void>;
  pause(id: string): void | Promise<void>;
  resume(id: string, file?: File): void | Promise<void>;
  cancel(id: string): void | Promise<void>;
  getQuota?(): { limitBytes; usedBytes; maxFileSizeBytes? } | undefined;
}
```

`UploadItem`: `id, name, sizeBytes, transferredBytes, speedBytesPerSecond, state, errorCode?, requiresFile?`.
States: `idle | reserving | uploading | paused | completing | ready | error | canceled`.
Set `requiresFile: true` (e.g. after reload) and the UI asks the user to re-select the file, then calls `resume(id, file)`. The controller must return a new array/objects from `getItems()` after changes and call listeners; the component re-reads on each notification.

Error codes with tailored copy: `STORAGE_QUOTA_EXCEEDED` (quota hint), `FILE_TOO_LARGE`, `FILE_TYPE_NOT_ALLOWED` (fatal: no retry), `UPLOAD_LIMIT_EXCEEDED`, `UPLOAD_SESSION_EXPIRED`, `RESERVATION_EXPIRED`, `FILE_SIZE_MISMATCH`, `CHECKSUM_MISMATCH`, `STORAGE_PROVIDER_UNAVAILABLE`, `BILLING_UNAVAILABLE`, `NETWORK_ERROR`. Unknown codes show a generic retryable message. Override copy through `labels` or wrap `describeStorageError`.

## Theming & accessibility

Styles use `--asv-*` variables that fall back to AuthCenter/Billing tokens (`--surface`, `--text-primary`, `--primary`, …) and neutral literals; light/dark follows the host (`[data-theme]` / `prefers-color-scheme`). Native buttons (full keyboard support, visible focus), `role=progressbar`/`meter`, polite live region for state changes, 44px touch targets on coarse pointers, container-query layout, `prefers-reduced-motion` and forced-colors support. Units are binary (GiB/MiB).

## Build / test

```
npm run build -w @aryuki-dev/storage-vue
npm test -w @aryuki-dev/storage-vue   # builds, then node --test (Vue SSR render, no browser)
npm pack -w @aryuki-dev/storage-vue --ignore-scripts --pack-destination <dir>   # local verify only
```

Private releases use GitHub Packages under `@aryuki-dev`. Each subsequent release requires owner approval. Workspace examples are in the package's `examples/` directory.

## Browser verification (manual)

From BillingCenter run `npm run build -w @aryuki-dev/storage-vue` and serve the workspace with Vite. Open `/packages/storage-vue/examples/demo.html` in Microsoft Edge. Test the pause and resume controls, light and dark themes, keyboard focus, small viewports and reduced motion. The workspace's `design/edge-verify-storage.mjs` captures a local fixture in Edge.
