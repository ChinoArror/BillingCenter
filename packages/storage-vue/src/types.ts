export type UploadState =
  | 'idle'
  | 'reserving'
  | 'uploading'
  | 'paused'
  | 'completing'
  | 'ready'
  | 'error'
  | 'canceled';

export interface UploadItem {
  id: string;
  name: string;
  sizeBytes: number;
  transferredBytes: number;
  speedBytesPerSecond: number;
  state: UploadState;
  /** Stable code, e.g. STORAGE_QUOTA_EXCEEDED. Only meaningful when state is "error". */
  errorCode?: string;
  /** True when resume needs the user to re-select the file (e.g. after a page reload). */
  requiresFile?: boolean;
}

export interface UploadQuota {
  limitBytes: number;
  usedBytes: number;
  /** Per-file limit from the effective policy, if known. */
  maxFileSizeBytes?: number;
}

/**
 * Contract implemented by the App (typically a thin adapter over @aryuki-dev/transfer-client).
 * Methods may return a promise; rejections are surfaced through the `error` event.
 */
export interface UploadController {
  getItems(): readonly UploadItem[];
  /** Notify on any change. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  enqueue(files: readonly File[]): void | Promise<void>;
  pause(id: string): void | Promise<void>;
  resume(id: string, file?: File): void | Promise<void>;
  cancel(id: string): void | Promise<void>;
  /** Optional: enables the quota summary. */
  getQuota?(): UploadQuota | undefined;
}

export interface StorageUploaderLabels {
  title: string;
  dropHint: string;
  choose: string;
  empty: string;
  pause: string;
  resume: string;
  retry: string;
  cancel: string;
  reselect: string;
  quotaSummary: (used: string, limit: string) => string;
  states: Record<UploadState, string>;
}
