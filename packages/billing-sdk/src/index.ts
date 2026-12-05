import { ApiError, checked, parseStoragePolicy, parseStorageUsage, requestJson, requireString, storageIdentifier } from '@aryuki-dev/shared-types';
import type { Entitlement, Model, QuotaWindow, RequestOptions, StoragePolicy, StorageProof,
  StorageReservation, StorageReserve, StorageUsage, Transport, UsageSummary } from '@aryuki-dev/shared-types';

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

}

export class BillingBrowserClient {
  async checkout(input:{price_code:string; quantity:number; operation_id:string}, signal?:AbortSignal) {
    return this.post<{order_id:string; url:string}>('/v1/checkout/session',signal,input,
      requireString(input.operation_id,'operation ID'));
  }

  portal(signal?:AbortSignal) {
    return this.post<{url:string}>('/v1/billing/portal',signal);
  }

  private async post<T extends {url:string}>(path:string,signal?:AbortSignal,body?:unknown,key?:string):Promise<T> {
    if (typeof window==='undefined') throw new TypeError('BillingBrowserClient requires the Billing browser origin');
    const response=await checked(await fetch(path,{
      method:'POST',credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',signal,
      ...(body===undefined ? {} : {headers:{'Content-Type':'application/json','Idempotency-Key':key!},body:JSON.stringify(body)}),
    }));
    const result=await response.json() as T;
    const destination=typeof result?.url==='string' && URL.canParse(result.url) ? new URL(result.url) : null;
    const host=key ? 'checkout.stripe.com' : 'billing.stripe.com';
    if (destination?.origin!=='https://'+host || destination.username || destination.password || destination.pathname==='/') {
      throw new ApiError(502,'invalid_stripe_url');
    }
    return result;
  }
}
