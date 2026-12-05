import { ApiError, parseStoragePolicy, parseStorageUsage, requestJson, requireString, storageIdentifier } from '@aryuki-dev/shared-types';
import type { Entitlement, Model, Operation, QuotaWindow, RequestOptions, StoragePolicy, StorageProof,
  StorageReservation, StorageReserve, StorageUsage, Transport, UsageSummary } from '@aryuki-dev/shared-types';

interface StorageOperation {operation_id:string; resource:string}
interface MeterOperation {operation_id:string; meter_code:string}

function readWindow(value: QuotaWindow) {
  if (!value || !Number.isInteger(value.remaining_percent) || value.remaining_percent < 0 || value.remaining_percent > 100
      || (value.resets_at !== null && (typeof value.resets_at !== 'string' || !Number.isFinite(Date.parse(value.resets_at))))) {
    throw new ApiError(502, 'invalid_usage_response');
  }
  return {remaining_percent:value.remaining_percent, resets_at:value.resets_at};
}

function isQuantity(value: unknown): value is number | string {
  return (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
    || (typeof value === 'string' && /^\d+$/.test(value));
}

export class BillingClient {
  constructor(private readonly transport:Transport) {}

  async usage(options:RequestOptions): Promise<UsageSummary> {
    const response = await requestJson<UsageSummary>(this.transport, '/v1/me/usage', 'GET', options);
    if (!isQuantity(response?.extra_credits?.available) || typeof response.allow_extra_usage !== 'boolean') {
      throw new ApiError(502, 'invalid_usage_response');
    }
    const usage: UsageSummary = {
      session:readWindow(response.session), weekly:readWindow(response.weekly),
      extra_credits:{available:response.extra_credits.available}, allow_extra_usage:response.allow_extra_usage
    };
    const storage = response.storage;
    if (isQuantity(storage?.used_bytes) && isQuantity(storage?.limit_bytes)) {
      usage.storage = parseStorageUsage(storage) ?? {used_bytes:storage.used_bytes, limit_bytes:storage.limit_bytes};
    }
    const resets = response.reset_cards?.available;
    if (typeof resets === 'number' && isQuantity(resets)) usage.reset_cards = {available:resets};
    if (Array.isArray(response.meters)) {
      usage.meters = response.meters
        .filter(item => typeof item?.meter_code === 'string' && isQuantity(item.available))
        .map(item => ({meter_code:item.meter_code, available:item.available}));
    }
    return usage;
  }

  entitlements(options:RequestOptions) {
    return requestJson<{items:Entitlement[]}>(this.transport, '/v1/me/entitlements', 'GET', options);
  }

  listModels(options:RequestOptions, capability?:string) {
    const query = capability ? '?' + new URLSearchParams({capability}) : '';
    return requestJson<{items:Model[]}>(this.transport, '/v1/models' + query, 'GET', options);
  }

  storageReserve(input:StorageOperation & {bytes:number}, options:RequestOptions) {
    if (!isQuantity(input.bytes)) throw new TypeError('Invalid storage bytes');
    return this.operation('/v1/storage/reserve', input, options);
  }

  storageCommit(input:StorageOperation & {object_id:string; generation:string}, options:RequestOptions) {
    return this.operation('/v1/storage/commit', input, options);
  }

  storageRelease(input:StorageOperation, options:RequestOptions) {
    return this.operation('/v1/storage/release', input, options);
  }

  async storagePolicy(appId:string, options:RequestOptions): Promise<StoragePolicy> {
    if (!storageIdentifier.test(appId)) throw new TypeError('Invalid app ID');
    const result = parseStoragePolicy(await requestJson(this.transport,'/v1/storage/policies/'+appId,'GET',options));
    if (!result || result.app_id !== appId) throw new ApiError(502,'invalid_storage_policy');
    return result;
  }

  reserveAttachment(input:StorageReserve, options:RequestOptions) {
    return this.attachmentCommand<StorageReservation>('reserve',input,options);
  }

  commitAttachment(input:{app_id:string; operation_id:string; reservation_id:string; object_id:string; actual_size_bytes:number; proof:StorageProof}, options:RequestOptions) {
    return this.attachmentCommand<StorageReservation>('commit',input,options);
  }

  renewAttachment(input:{app_id:string; operation_id:string; reservation_id:string; ttl_seconds:number}, options:RequestOptions) {
    return this.attachmentCommand<StorageReservation>('renew',input,options);
  }

  releaseAttachment(input:{app_id:string; operation_id:string} & (
    {resource_type:'reservation'; resource_id:string; reason:'canceled'|'expired'|'upload_failed'}
    | {resource_type:'allocation'; resource_id:string; reason:'object_deleted'; generation:number}
  ), options:RequestOptions) {
    return this.attachmentCommand<{state:'released'}>('release',input,options);
  }

  storageReservation(appId:string, id:string, options:RequestOptions) {
    return requestJson<StorageReservation>(this.transport,'/v1/storage/reservations/'+encodeURIComponent(id)
      +'?'+new URLSearchParams({app_id:appId}),'GET',options);
  }

  async storageBreakdown(appId:string, options:RequestOptions): Promise<StorageUsage> {
    const data = parseStorageUsage(await requestJson(this.transport,'/v1/storage/breakdown?'
      +new URLSearchParams({app_id:appId}),'GET',options));
    if (!data) throw new ApiError(502,'invalid_storage_usage');
    return data;
  }

  private attachmentCommand<T>(verb:string, input:{app_id:string;operation_id:string}, options:RequestOptions) {
    if (!storageIdentifier.test(input.app_id)) throw new TypeError('Invalid app ID');
    return requestJson<T>(this.transport,'/v1/storage/'+verb,'POST',
      {...options,idempotencyKey:requireString(input.operation_id,'operation ID')},input);
  }

  reserveMeter(input:MeterOperation & {quantity:number}, options:RequestOptions) {
    if (!isQuantity(input.quantity)) throw new TypeError('Invalid meter quantity');
    return this.operation('/v1/meters/reserve', input, options);
  }

  commitMeter(input:MeterOperation, options:RequestOptions) {
    return this.operation('/v1/meters/commit', input, options);
  }

  releaseMeter(input:MeterOperation, options:RequestOptions) {
    return this.operation('/v1/meters/release', input, options);
  }

  redeemReset(cardId:string, operationId:string, options:RequestOptions) {
    return this.operation('/v1/resets/redeem', {operation_id:operationId, card_id:cardId}, options);
  }

  checkout(input:{price_code:string; quantity:number; operation_id:string}, options:RequestOptions) {
    return requestJson<{order_id:string; url:string}>(this.transport, '/v1/checkout/session', 'POST',
      {...options, idempotencyKey:requireString(input.operation_id, 'operation ID')}, input);
  }

  portal(options:RequestOptions) {
    return requestJson<{url:string}>(this.transport, '/v1/billing/portal', 'POST', options);
  }

  private operation<T extends {operation_id:string}>(path:string, input:T, options:RequestOptions) {
    return requestJson<Operation>(this.transport, path, 'POST',
      {...options, idempotencyKey:requireString(input.operation_id, 'operation ID')}, input);
  }
}
