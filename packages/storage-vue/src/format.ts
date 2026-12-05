import type { StorageUploaderLabels, UploadState } from './types.js';

const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'] as const;

/** Binary units (platform limits are expressed in GiB/MiB). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '\u2014';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '\u2014';
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function progressPercent(transferred: number, total: number): number {
  if (!(total > 0)) return 0;
  return Math.max(0, Math.min(100, Math.floor((transferred / total) * 100)));
}

export interface ErrorDescription {
  message: string;
  kind: 'quota' | 'retryable' | 'fatal';
}

const MESSAGES: Record<string, ErrorDescription> = {
  STORAGE_QUOTA_EXCEEDED: { kind: 'quota', message: 'Not enough storage space. Free up space or upgrade your plan, then try again.' },
  FILE_TOO_LARGE: { kind: 'fatal', message: 'This file is larger than the allowed size.' },
  FILE_TYPE_NOT_ALLOWED: { kind: 'fatal', message: 'This file type is not allowed.' },
  UPLOAD_LIMIT_EXCEEDED: { kind: 'retryable', message: 'Too many uploads at once. Wait for others to finish.' },
  UPLOAD_SESSION_EXPIRED: { kind: 'retryable', message: 'The upload session expired. Retry to start again.' },
  RESERVATION_EXPIRED: { kind: 'retryable', message: 'The space reservation expired. Retry to reserve again.' },
  FILE_SIZE_MISMATCH: { kind: 'fatal', message: 'The file changed during upload. Select it again.' },
  CHECKSUM_MISMATCH: { kind: 'retryable', message: 'The upload could not be verified. Retry.' },
  STORAGE_PROVIDER_UNAVAILABLE: { kind: 'retryable', message: 'Storage is temporarily unavailable. Retry later.' },
  BILLING_UNAVAILABLE: { kind: 'retryable', message: 'Usage service is temporarily unavailable. Retry later.' },
  NETWORK_ERROR: { kind: 'retryable', message: 'Network problem. Check your connection and retry.' }
};

export function describeStorageError(code: string | undefined): ErrorDescription {
  if (code && MESSAGES[code]) return MESSAGES[code];
  return { kind: 'retryable', message: code ? `Upload failed (${code}).` : 'Upload failed.' };
}

export const DEFAULT_LABELS: StorageUploaderLabels = {
  title: 'Uploads',
  dropHint: 'Drop files here or',
  choose: 'Choose files',
  empty: 'No files yet.',
  pause: 'Pause',
  resume: 'Resume',
  retry: 'Retry',
  cancel: 'Cancel',
  reselect: 'Select file to resume',
  quotaSummary: (used, limit) => `${used} of ${limit} used`,
  states: {
    idle: 'Queued',
    reserving: 'Reserving space',
    uploading: 'Uploading',
    paused: 'Paused',
    completing: 'Finishing',
    ready: 'Done',
    error: 'Failed',
    canceled: 'Canceled'
  }
};

export const ACTIVE_STATES: ReadonlySet<UploadState> = new Set(['idle', 'reserving', 'uploading', 'paused', 'completing']);
