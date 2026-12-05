import { MAX_PROXY_REQUEST_BYTES, storageInteger } from '@aryuki-dev/shared-types';
import type { StoragePolicy, TransferMode } from '@aryuki-dev/shared-types';

export function planUpload(policy:StoragePolicy, bytes:number, providerModes:readonly TransferMode[], preferred:TransferMode) {
  if (!policy.enabled) throw new Error('storage_reservations_closed');
  if (!storageInteger(bytes,policy.allow_empty ? 0 : 1,policy.max_file_size_bytes)) throw new Error('file_too_large');
  const multipart = policy.multipart_enabled && bytes >= policy.multipart_threshold_bytes;
  const partBytes = multipart ? policy.part_size_bytes : bytes;
  const modes = [preferred,preferred === 'direct' ? 'proxy' : 'direct'] as const;
  const mode = modes.find(item => policy.allowed_transfer_modes.includes(item) && providerModes.includes(item)
    && (item !== 'proxy' || partBytes <= MAX_PROXY_REQUEST_BYTES));
  if (!mode) throw new Error('transfer_mode_unavailable');
  return {mode,multipart,partBytes,parts:multipart ? Math.ceil(bytes/partBytes) : 0};
}
