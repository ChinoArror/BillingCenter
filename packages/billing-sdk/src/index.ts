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

const meterCode = /^[a-z][a-z0-9_-]{0,63}$/;
const operationPattern = /^[A-Za-z0-9_.:-]{8,160}$/;

export type ResetCardKind = 'session' | 'weekly' | 'full' | 'forgiveness';
export type ResetCard = { card_id:string; kind:ResetCardKind; state:'available'|'redeemed'|'expired'|'revoked'; source:string;
  expires_at:string|null; issued_at:string; redeemed_at:string|null };
export type MeterBalance = { app_id:string; meter_code:string; unit:string; available:number; used:number; reserved:number; limit:number };
export type MeterReservation = { state:'reserved'; duplicate:boolean; operation_id:string; expires_at:string };
export type MeterCommandResult = { state:'committed'|'released'; duplicate:boolean };
export type SubscriptionStatus = 'active'|'trialing'|'past_due'|'incomplete'|'incomplete_expired'|'canceled'|'unpaid'|'paused';
export type Subscription = { id:string; app_id:string; plan_id:string; plan_name:string; status:SubscriptionStatus|string;
  current_period_end:number|null; cancel_at_period_end:boolean; interval:'month'|'year'|null; unit_amount:number|null;
  currency:string|null; access_until:number|null; active:boolean };
export type ResetRedemption = { state:'redeemed'; duplicate:boolean; card:ResetCard; affected?:string[] };


/** Read-only Billing information for one App (GET /v1/apps/{app}/me/*). AI windows are percentages only. */
export type AppAiWindow = { remaining_percent:number; consumed_percent:number; status:'available'|'exhausted'|'not_included'; resets_at:string|null };
export type AppBillingStatus = { access:{ has_access:boolean; access_model?:string; source:string|null; permanent:boolean; valid_until:number|null };
  subscription:{ plan_name:string; status:string; current_period_end:number|null; cancel_at_period_end:boolean; pending_plan_name:string|null; access_until:number|null }|null };
export type AppAllowance = { ai:{ shared_across_apps:true; session:AppAiWindow; weekly:AppAiWindow; credits_available:number|null; allow_extra_usage:boolean }|null };
export type AppMeter = { meter_code:string; display_name:string; unit:string; kind:string; limit:number|null; used:number|null; reserved:number|null; available:number|null };
export type AppStorage = { app_used_bytes:number; account_limit_bytes:number; account_used_bytes:number|null; account_available_bytes:number|null;
  over_limit:{ state:string; deadline_at:number }|null };
export type AppUsageHistory = { kind:'ai'|'meter'|'storage'; from:number; to:number; items:Array<Record<string, unknown>> };

function appPath(appId:string) {
  if (!storageIdentifier.test(appId)) throw new TypeError('Invalid app ID');
  return encodeURIComponent(appId);
}

function meterTarget(appId:string, code:string) {
  if (!storageIdentifier.test(appId)) throw new TypeError('Invalid app ID');
  if (!meterCode.test(code)) throw new TypeError('Invalid meter code');
}

function operationKey(value:string) {
  const key = requireString(value,'operation ID');
  if (!operationPattern.test(key)) throw new TypeError('Operation IDs are 8-160 characters of letters, digits, _ . : -');
  return key;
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

  /** The signed-in user's App subscriptions (GET /v1/me/subscriptions). Read-only; manage them in the Billing portal. */
  async subscriptions(options:RequestOptions): Promise<{items:Subscription[]}> {
    const response = await requestJson<{items:Subscription[]}>(this.transport, '/v1/me/subscriptions', 'GET', options);
    if (!Array.isArray(response?.items)) throw new ApiError(502, 'invalid_subscriptions_response');
    return {items:response.items.filter(item => typeof item?.id === 'string' && typeof item.app_id === 'string'
      && typeof item.plan_id === 'string' && typeof item.active === 'boolean')};
  }

  /** This App's access and subscription status for the person (no prices). Needs a token with billing:read. */
  appBillingStatus(appId:string, options:RequestOptions) { return requestJson<AppBillingStatus>(this.transport, `/v1/apps/${appPath(appId)}/me/billing-status`, 'GET', options); }
  /** AI windows as percentages, reset times and AI Credits, when the App uses AI. */
  appAllowance(appId:string, options:RequestOptions) { return requestJson<AppAllowance>(this.transport, `/v1/apps/${appPath(appId)}/me/allowance`, 'GET', options); }
  appMeters(appId:string, options:RequestOptions) { return requestJson<{items:AppMeter[]}>(this.transport, `/v1/apps/${appPath(appId)}/me/meters`, 'GET', options); }
  appStorage(appId:string, options:RequestOptions) { return requestJson<AppStorage>(this.transport, `/v1/apps/${appPath(appId)}/me/storage`, 'GET', options); }
  appUsageHistory(appId:string, query:{kind:'ai'|'meter'|'storage'; from?:number; to?:number}, options:RequestOptions) {
    const params = new URLSearchParams({ kind: query.kind, ...(query.from ? { from: String(query.from) } : {}), ...(query.to ? { to: String(query.to) } : {}) });
    return requestJson<AppUsageHistory>(this.transport, `/v1/apps/${appPath(appId)}/me/usage-history?${params}`, 'GET', options);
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

  /**
   * Files Billing asked this App to delete for the signed-in user because their storage stayed over the limit past the
   * deadline. Delete each file, then release its allocation (storageRelease with reason 'object_deleted'). Call this
   * when the user opens the App or on the App's own schedule; an empty list means nothing to do.
   */
  storageRemovals(appId:string, options:RequestOptions) {
    return requestJson<{items:Array<{object_id:string;generation:number;bytes:number;requested_at:number}>;reason:'storage_over_limit'|null}>(
      this.transport,'/v1/storage/removals?'+new URLSearchParams({app_id:appId}),'GET',options);
  }

  /** Generic App meter balance for the signed-in user. Requires the App's service token and the meter:report scope. */
  meterBalance(appId:string, code:string, options:RequestOptions) {
    meterTarget(appId,code);
    return requestJson<MeterBalance>(this.transport,'/v1/meters/balance?'+new URLSearchParams({app_id:appId,meter_code:code}),'GET',options);
  }

  /** Reserves quantity before doing the work. Retrying with the same operation_id is idempotent. */
  reserveMeter(input:{app_id:string; meter_code:string; operation_id:string; quantity:number; business_object?:string}, options:RequestOptions) {
    return this.meterCommand<MeterReservation>('reserve',input,options);
  }

  /** Settles a reservation with the quantity actually used (at most the reserved quantity). */
  commitMeter(input:{app_id:string; meter_code:string; operation_id:string; actual_quantity:number}, options:RequestOptions) {
    return this.meterCommand<MeterCommandResult>('commit',input,options);
  }

  /** Returns an unused reservation. */
  releaseMeter(input:{app_id:string; meter_code:string; operation_id:string; reason?:string}, options:RequestOptions) {
    return this.meterCommand<MeterCommandResult>('release',input,options);
  }

  /** Reset cards owned by the signed-in user (Billing session). */
  resetCards(options:RequestOptions) {
    return requestJson<{items:ResetCard[]}>(this.transport,'/v1/me/reset-cards','GET',options);
  }

  /** Redeems one of the user's reset cards from an App. Never changes Extra AI Credits. */
  redeemReset(input:{app_id:string; card_id:string; operation_id:string}, options:RequestOptions) {
    if (!storageIdentifier.test(input.app_id)) throw new TypeError('Invalid app ID');
    requireString(input.card_id,'card ID');
    return requestJson<ResetRedemption>(this.transport,'/v1/resets/redeem','POST',{...options,idempotencyKey:operationKey(input.operation_id)},input);
  }

  private meterCommand<T>(verb:string, input:{app_id:string; meter_code:string; operation_id:string}, options:RequestOptions) {
    meterTarget(input.app_id,input.meter_code);
    return requestJson<T>(this.transport,'/v1/meters/'+verb,'POST',{...options,idempotencyKey:operationKey(input.operation_id)},input);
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
