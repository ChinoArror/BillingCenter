export const STORAGE_PROTOCOL_VERSION = 1;
export const MAX_FILE_BYTES = 3 * 1024 ** 3;
export const MAX_PROXY_REQUEST_BYTES = 96_000_000;
export const STORAGE_PART_SIZES = [8, 16, 32, 64].map(size => size * 1024 ** 2);
export const storageIdentifier = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

export type TransferMode = 'direct' | 'proxy';
export type StorageUsage = {
  used_bytes: number;
  reserved_bytes: number;
  limit_bytes: number;
  available_bytes: number;
  overage_bytes: number;
  overage_with_reservations_bytes: number;
};

export interface StoragePolicy {
  app_id: string;
  policy_id: string;
  policy_version: number;
  enabled: boolean;
  max_file_size_bytes: number;
  allow_empty: boolean;
  multipart_enabled: boolean;
  multipart_threshold_bytes: number;
  part_size_bytes: number;
  default_concurrency: number;
  max_concurrency: number;
  max_active_uploads: number;
  allowed_transfer_modes: TransferMode[];
  reservation_ttl_seconds: number;
  max_session_lifetime_seconds: number;
  quota_scope: 'user_shared';
}

export type UploadState = 'reserved' | 'uploading' | 'completing' | 'commit_pending' | 'ready' | 'cleanup_pending' | 'released';
export interface UploadSession {
  session_id: string;
  object_id: string;
  upload_type: 'single' | 'multipart';
  transfer_mode: TransferMode;
  size_bytes: number;
  policy_version: number;
  part_size_bytes: number;
  total_parts: number;
  concurrency: number;
  expires_at: number;
  state: UploadState;
}

export interface StorageAppConfig {
  policy_id: string;
  registry_version: number;
  protocol_version: number;
  sdk_version: string | null;
}

export interface StorageReserve {
  app_id: string;
  operation_id: string;
  object_id: string;
  bytes: number;
  policy_version: number;
  generation?: number;
  ttl_seconds?: number;
}

export interface StorageProof {
  provider: string;
  bucket_ref: string;
  object_version: string;
  etag: string;
}

export interface StorageReservation {
  state: 'reserved' | 'committed' | 'released' | 'expired';
  reservation_id: string;
  object_id: string;
  generation: number;
  reserved_bytes: number;
  actual_size_bytes?: number;
  expires_at: number;
  available_bytes?: number;
}

export function storageInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function parseStoragePolicy(value: unknown): StoragePolicy | null {
  if (typeof value !== 'object' || value === null) return null;
  const p = value as StoragePolicy;
  if (typeof p.app_id !== 'string' || !storageIdentifier.test(p.app_id)
      || typeof p.policy_id !== 'string' || !storageIdentifier.test(p.policy_id)
      || !storageInteger(p.policy_version,1,Number.MAX_SAFE_INTEGER) || typeof p.enabled !== 'boolean'
      || typeof p.allow_empty !== 'boolean' || typeof p.multipart_enabled !== 'boolean'
      || !storageInteger(p.max_file_size_bytes,1,MAX_FILE_BYTES)
      || !storageInteger(p.multipart_threshold_bytes,1,MAX_FILE_BYTES)
      || !STORAGE_PART_SIZES.includes(p.part_size_bytes)
      || !storageInteger(p.max_concurrency,1,16) || !storageInteger(p.default_concurrency,1,p.max_concurrency)
      || !storageInteger(p.max_active_uploads,1,100)
      || !storageInteger(p.reservation_ttl_seconds,60,86_400)
      || !storageInteger(p.max_session_lifetime_seconds,p.reservation_ttl_seconds,604_800)
      || p.quota_scope !== 'user_shared' || !Array.isArray(p.allowed_transfer_modes)
      || p.allowed_transfer_modes.length < 1 || p.allowed_transfer_modes.length > 2
      || new Set(p.allowed_transfer_modes).size !== p.allowed_transfer_modes.length
      || !p.allowed_transfer_modes.every(mode => mode === 'direct' || mode === 'proxy')) return null;
  if (p.allowed_transfer_modes.length === 1 && p.allowed_transfer_modes[0] === 'proxy'
      && Math.min(p.max_file_size_bytes, p.multipart_enabled ? p.multipart_threshold_bytes - 1 : MAX_FILE_BYTES) > MAX_PROXY_REQUEST_BYTES) return null;
  return {
    app_id:p.app_id,policy_id:p.policy_id,policy_version:p.policy_version,enabled:p.enabled,allow_empty:p.allow_empty,
    max_file_size_bytes:p.max_file_size_bytes,multipart_enabled:p.multipart_enabled,
    multipart_threshold_bytes:p.multipart_threshold_bytes,part_size_bytes:p.part_size_bytes,
    default_concurrency:p.default_concurrency,max_concurrency:p.max_concurrency,max_active_uploads:p.max_active_uploads,
    allowed_transfer_modes:[...p.allowed_transfer_modes],reservation_ttl_seconds:p.reservation_ttl_seconds,
    max_session_lifetime_seconds:p.max_session_lifetime_seconds,quota_scope:p.quota_scope,
  };
}

export function parseStorageUsage(value: unknown): StorageUsage | null {
  if (typeof value !== 'object' || value === null) return null;
  const s = value as StorageUsage;
  if (![s.used_bytes,s.limit_bytes,s.reserved_bytes,s.available_bytes,s.overage_bytes,s.overage_with_reservations_bytes]
      .every(bytes => storageInteger(bytes,0,Number.MAX_SAFE_INTEGER))) return null;
  return { used_bytes:s.used_bytes,reserved_bytes:s.reserved_bytes,limit_bytes:s.limit_bytes,available_bytes:s.available_bytes,
    overage_bytes:s.overage_bytes,overage_with_reservations_bytes:s.overage_with_reservations_bytes };
}
