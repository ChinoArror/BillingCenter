// Small typed helpers for the Billing administration pages. All calls are same-origin and use
// the HttpOnly Billing session cookie; the server enforces scopes on every request.
import { verifyItsYou } from './reauth';

export type AdminResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string };

const messages: Record<string, string> = {
  authentication_required: 'Your session has ended. Sign in again to continue.',
  cost_currency_required: 'Set the provider cost currency in AI models → Usage before entering costs or a daily cost cap.',
  cost_currency_in_use: 'Costs are already entered in the current currency. Clear them before changing the currency, so no amount is silently re-denominated.',
  invalid_cost_currency: 'Enter a three-letter ISO 4217 currency code, for example USD.',
  billing_admin_required: 'Your account does not have permission for this action.',
  recent_login_required: 'This change needs a recent sign-in. Choose “Verify it’s you”, then retry within five minutes.',
  invalid_access_grant: 'This permission can’t be granted to that person. The Owner already has every permission.',
  invalid_origin: 'This request was blocked for security reasons. Reload the page and try again.',
  reason_required: 'Enter an audit reason of at least three characters.',
  idempotency_conflict: 'This command was already submitted with different details. Start a new command.',
  gift_app_not_lifetime: 'Only active lifetime Apps can be gifted.',
  gift_meter_not_active: 'The selected meter is not active.',
  invalid_user: 'Choose a person from the search results, or paste their exact user ID.',
  reset_not_needed: 'There is no usage to reset.',
  reset_card_not_revocable: 'Only unused cards can be revoked.',
  default_price_version_conflict: 'The default price changed in the meantime. Reload and review it again.',
  invalid_default_price: 'Check the amount, currency and tax behavior.',
  configuration_required: 'Configuration is required before this product can be sold.',
  product_not_restorable: 'This product can no longer be restored.',
  retirement_in_progress: 'Retirement is already running for this product.',
  stripe_provisioning_pending: 'Stripe did not confirm the change yet. It will be retried; you can also try again.',
  provisioning_reconciliation_required: 'This product needs manual reconciliation with Stripe before it can be provisioned.',
  meter_version_conflict: 'This meter changed in the meantime. Reload and try again.',
  meter_kind_immutable: 'A meter kind cannot be changed after creation.',
  invalid_meter_definition: 'Check the meter fields.',
  model_not_found: 'The model is no longer registered.',
  directory_unavailable: 'People search is temporarily unavailable. Try again shortly.',
  personal_account_required: 'This action needs a personal account, not the platform Owner account.',
  network_error: 'Could not reach Aryuki Billing. Check your connection and try again.',
  request_timeout: 'The request took too long. It may still finish; refresh before retrying.',
  admin_operation_unavailable: 'This information is temporarily unavailable. Try again shortly.',
  invalid_storage_policy: 'Check the storage policy values.',
  policy_version_conflict: 'This policy changed in the meantime. Reload and review it again.',
  storage_policy_unavailable: 'Storage policies are temporarily unavailable.',
  invalid_storage_app: 'Choose an App first.',
  gift_not_found: 'This gift no longer exists.',
  plan_retired: 'Retired plans cannot be changed.',
  invalid_filter: 'That filter is not supported.',
  check_rate_limited: 'A check ran moments ago. Try again in 30 seconds.',
  billing_unavailable: 'Billing is temporarily unavailable.',
  invalid_rule_criteria: 'Those conditions aren’t supported. Review who qualifies and try again.',
  too_many_rule_criteria: 'Use up to 100 domains and 200 email addresses.',
  invalid_rule_domain: 'One of the domains isn’t valid. Use a form like example.com.',
  invalid_rule_email: 'One of the email addresses isn’t valid.',
  invalid_deletion_order: 'Choose newest, oldest or largest first.',
  invalid_grace_days: 'Enter 1–365 days.',
  invalid_extension: 'Extend by 1–90 days.',
  storage_overage_not_found: 'This person is no longer over their storage limit.',
  topup_rate_required: 'Set the credits per HK$1 before turning the top-up on.',
  invalid_topup_rate: 'Enter credits per HK$1 greater than 0 and at most 1, for example 0.128.',
  model_prices_required: 'Enter both token prices in US dollars before turning the alias on: requests are charged at these prices.',
  cost_currency_fixed_usd: 'AI costs are measured in US dollars (owner decision).',
  invalid_topup_settings: 'Those settings aren’t valid.',
  stripe_not_configured: 'Stripe is not configured for Billing.',
  topup_not_refundable: 'Top-ups are not refundable. Tick the override to refund this one on purpose.',
};

export function describeError(code: string): string {
  return messages[code] ?? 'The request could not be completed. Please try again.';
}

async function call<T>(path: string, init: RequestInit = {}): Promise<AdminResult<T>> {
  try {
    const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(10_000), ...init });
    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    if (!response.ok) return { ok: false, status: response.status, code: typeof data?.code === 'string' ? data.code : 'request_failed' };
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, status: 0, code: 'network_error' };
  }
}

export const adminGet = <T>(path: string) => call<T>(path);

export async function adminSend<T>(path: string, method: 'POST' | 'PUT' | 'PATCH', body: unknown, idempotencyKey?: string): Promise<AdminResult<T>> {
  const send = () => call<T>(path, { method, headers: { 'content-type': 'application/json', ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
    body: JSON.stringify(body) });
  const result = await send();
  // A recent sign-in is required: verify in Aryuki Account, then retry the same request (same idempotency key) once.
  if (!result.ok && result.code === 'recent_login_required' && await verifyItsYou()) return send();
  return result;
}

export function commandKey(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`;
}

export function formatEpoch(value: number | null | undefined) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value * 1000));
}

export function formatIso(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(date) : '—';
}

export function formatAmount(minor: number, currency: string) {
  return new Intl.NumberFormat('en', { style: 'currency', currency: currency.toUpperCase() }).format(minor / 100);
}

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

export const resetKindLabels: Record<string, string> = {
  session: '5-hour reset', weekly: 'Weekly reset', full: 'Full reset (5-hour and Weekly)', forgiveness: 'Usage forgiveness',
};

export function dateInputToEpoch(value: string): number | null {
  if (!value) return null;
  const time = Date.parse(value + 'T23:59:59Z');
  return Number.isFinite(time) ? Math.floor(time / 1000) : null;
}
