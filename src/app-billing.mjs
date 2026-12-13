// Read-only Billing information for one App and the authorized person (design/mcp-authorization 15 §6).
// GET /v1/apps/{app_id}/me/{billing-status|allowance|meters|storage|usage-history}
// Authentication: the App's service credential + a user bearer (V2 App session token or MCP delegated token) with the
// capability `billing:read`. Nothing here buys, pays, redeems, changes plans or administers; no prices are returned.
// AI usage windows are percentages only (decision D15): no absolute totals, consumption or remaining amounts, and no
// token counts or billed units in history.
import { apiError, noStore } from './account-session.mjs';
import { authorizedApp, meterSummary } from './operations.mjs';
import { userQuotaCall } from './quota/user-quota.mjs';
import { storageLimit } from './storage-control.mjs';
import { storageStatus } from './storage-overage.mjs';

const route = /^\/v1\/apps\/([A-Za-z0-9][A-Za-z0-9_.-]{0,99})\/me\/(billing-status|allowance|meters|storage|usage-history)$/;
const json = (value) => Response.json(value, { headers: noStore });
const UNITS_PER_CREDIT = 1_000_000;

/** Builds an AI window view from the UserQuota snapshot, keeping only the allowed fields (server-side allowlist). */
export function windowView(raw) {
  const remaining = Number.isInteger(raw?.remaining_percent) ? Math.max(0, Math.min(100, raw.remaining_percent)) : 0;
  const included = raw?.included === true;
  return {
    remaining_percent: included ? remaining : 0,
    consumed_percent: included ? 100 - remaining : 0,
    status: !included ? 'not_included' : remaining === 0 ? 'exhausted' : 'available',
    resets_at: typeof raw?.resets_at === 'string' ? raw.resets_at : null,
  };
}

async function appMeters(env, appId) {
  const row = await env.DB.prepare(`SELECT json_extract(config_json,'$.resource_meters') AS meters FROM billing_app_version_commands
    WHERE app_id=? ORDER BY revision DESC LIMIT 1`).bind(appId).first().catch(() => null);
  try { return JSON.parse(row?.meters ?? '[]'); } catch { return []; }
}

async function billingStatus(env, appId, userUuid) {
  const now = Math.floor(Date.now() / 1000);
  const app = await env.DB.prepare(`SELECT access_model FROM registered_apps WHERE app_id=? AND status='active'`).bind(appId).first();
  if (!app) return { access: { has_access: false, source: null, permanent: false, valid_until: null }, subscription: null };
  const entitlement = app.access_model === 'free' ? { source: 'free', permanent: 1, valid_until: null } : await env.DB.prepare(`SELECT source, permanent, valid_until FROM app_entitlements
    WHERE user_uuid=? AND app_id=? AND revoked_at IS NULL AND (permanent=1 OR valid_until>? OR (? = 'restricted' AND valid_until IS NULL))
    ORDER BY permanent DESC, valid_until DESC LIMIT 1`).bind(userUuid, appId, now, app.access_model).first();
  const sub = await env.DB.prepare(`SELECT p.name AS plan_name, s.status, s.current_period_end, s.cancel_at_period_end,
      (SELECT name FROM subscription_plans x WHERE x.plan_id=s.pending_plan_id) AS pending_plan_name,
      (SELECT MAX(e.valid_until) FROM app_entitlements e JOIN subscription_invoice_grants g ON g.entitlement_id=e.entitlement_id
        WHERE g.stripe_subscription_id=s.stripe_subscription_id AND e.revoked_at IS NULL) AS access_until
    FROM subscriptions s JOIN subscription_plans p ON p.plan_id=s.plan_id WHERE s.user_uuid=? AND s.app_id=? ORDER BY s.updated_at DESC LIMIT 1`)
    .bind(userUuid, appId).first().catch(() => null);
  return {
    access: { has_access: Boolean(entitlement), access_model: app.access_model, source: entitlement?.source ?? null, permanent: Boolean(entitlement?.permanent),
      valid_until: entitlement?.valid_until ?? null },
    subscription: sub ? { plan_name: sub.plan_name, status: sub.status, current_period_end: sub.current_period_end ?? null,
      cancel_at_period_end: sub.cancel_at_period_end === 1, pending_plan_name: sub.pending_plan_name ?? null, access_until: sub.access_until ?? null } : null,
  };
}

async function allowance(env, appId, userUuid) {
  if (!(await appMeters(env, appId)).includes('ai')) return { ai: null };
  const response = await userQuotaCall(env, userUuid, 'snapshot', {});
  if (!response.ok) throw new Error('allowance_unavailable');
  const snapshot = await response.json();
  const units = Number(snapshot?.extra_credits?.available ?? 0);
  return { ai: { shared_across_apps: true, session: windowView(snapshot?.session), weekly: windowView(snapshot?.weekly),
    credits_available: Number.isFinite(units) ? Math.floor(units / UNITS_PER_CREDIT * 100) / 100 : null, allow_extra_usage: snapshot?.allow_extra_usage === true } };
}

async function storage(env, appId, userUuid) {
  const limit = await storageLimit(env, userUuid);
  const response = await userQuotaCall(env, userUuid, 'storage-meter-breakdown', { app: appId, limit });
  const usage = response.ok ? await response.json() : null;
  const account = await userQuotaCall(env, userUuid, 'storage-meter-summary', { app: appId, limit });
  const total = account.ok ? await account.json() : null;
  const over = await storageStatus(env, userUuid);
  return { app_used_bytes: usage?.used_bytes ?? 0, account_limit_bytes: limit, account_used_bytes: total?.used_bytes ?? null,
    account_available_bytes: total?.available_bytes ?? null, over_limit: over.over ? { state: over.state, deadline_at: over.deadline_at } : null };
}

async function history(env, appId, userUuid, params) {
  const kind = params.get('kind');
  const to = Number(params.get('to') ?? Math.floor(Date.now() / 1000));
  const from = Number(params.get('from') ?? to - 30 * 86400);
  if (!['ai', 'meter', 'storage'].includes(kind) || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to <= from || to - from > 90 * 86400) {
    return apiError('invalid_history_request', 400);
  }
  if (kind === 'ai') {
    // Request counts only: token counts and billed units would let the percentage-only AI windows be reconstructed.
    const { results } = await env.DB.prepare(`SELECT (bucket/86400)*86400 AS day, model_code, SUM(requests) AS requests, SUM(succeeded) AS succeeded, SUM(failed) AS failed
      FROM ai_usage_hours WHERE app_id=? AND user_uuid=? AND bucket>=? AND bucket<? GROUP BY day, model_code ORDER BY day LIMIT 2000`).bind(appId, userUuid, from, to).all();
    return json({ kind, from, to, items: results.map(r => ({ day: new Date(r.day * 1000).toISOString().slice(0, 10), model: r.model_code, requests: r.requests, succeeded: r.succeeded, failed: r.failed })) });
  }
  const kinds = kind === 'storage' ? ['storage_committed', 'storage_removed'] : ['meter_committed', 'meter_granted', 'meter_grant_revoked', 'meter_released'];
  const { results } = await env.DB.prepare(`SELECT sequence, kind, payload, occurred_at FROM quota_usage_events WHERE user_uuid=? AND kind IN (SELECT value FROM json_each(?))
    AND json_extract(payload,'$.app')=? AND occurred_at>=? AND occurred_at<? ORDER BY sequence DESC LIMIT 200`).bind(userUuid, JSON.stringify(kinds), appId, from, to).all();
  return json({ kind, from, to, items: results.map(r => {
    let p = {}; try { p = JSON.parse(r.payload); } catch { /* ignore */ }
    return kind === 'storage' ? { at: r.occurred_at, event: r.kind, object_id: p.object_id ?? null, bytes: p.bytes ?? p.size ?? null }
      : { at: r.occurred_at, event: r.kind, meter_code: p.meter ?? null, quantity: p.quantity ?? p.actual ?? null };
  }) });
}

export async function appBillingRoute(path, request, env) {
  const match = route.exec(path);
  if (!match) return null;
  if (request.method !== 'GET') return apiError('method_not_allowed', 405);
  const [, appId, view] = match;
  const principal = await authorizedApp(request, env, appId, 'billing:read');
  if (principal instanceof Response) return principal;
  const { userUuid } = principal;
  if (userUuid === 'admin') return apiError('personal_account_required', 403);
  try {
    if (view === 'billing-status') return json(await billingStatus(env, appId, userUuid));
    if (view === 'allowance') return json(await allowance(env, appId, userUuid));
    if (view === 'meters') return json({ items: (await meterSummary(env, userUuid, appId)).map(m => ({ meter_code: m.meter_code, display_name: m.display_name,
      unit: m.unit, kind: m.meter_kind, limit: m.limit ?? null, used: m.used ?? null, reserved: m.reserved ?? null, available: m.available ?? null })) });
    if (view === 'storage') return json(await storage(env, appId, userUuid));
    return await history(env, appId, userUuid, new URL(request.url).searchParams);
  } catch { return apiError('billing_read_unavailable', 503); }
}
