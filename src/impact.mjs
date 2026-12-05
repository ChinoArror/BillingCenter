// Commercial impact preview (Billing B03): a read-only summary of what an App's commercial state
// touches before an administrator delists, hides, reprices or retires something. It never changes state.
import { apiError, noStore } from './account-session.mjs';
import { requireScope } from './operations.mjs';

const appPattern = /^[A-Za-z0-9_-]{1,64}$/;
const openCheckout = "('pending','dispatching','unknown','open','held')";
const liveSubscription = "('active','trialing','past_due','incomplete','unpaid','paused')";

function mentionsApp(json, appId) {
  try {
    const value = JSON.parse(json);
    const ids = [value?.lifetime_app_ids, value?.app_ids].flat().filter(Boolean);
    return ids.includes(appId) || value?.app_id === appId;
  } catch { return false; }
}

export async function appImpact(env, appId) {
  const db = env.DB;
  const now = Math.floor(Date.now() / 1000);
  const account = env.STRIPE_ACCOUNT_ID ?? '';
  const mode = env.STRIPE_WEBHOOK_MODE ?? '';
  const app = await db.prepare('SELECT app_id, access_model, status, registry_version FROM registered_apps WHERE app_id = ?').bind(appId).first();
  if (!app) return null;
  const [entitlements, sources, subscriptions, orders, products, plans, campaigns, gifts, storage] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS active, COUNT(DISTINCT user_uuid) AS users,
        SUM(CASE WHEN permanent = 1 THEN 1 ELSE 0 END) AS permanent
      FROM app_entitlements WHERE app_id = ? AND revoked_at IS NULL AND (permanent = 1 OR valid_until > ?)`).bind(appId, now).first(),
    db.prepare(`SELECT source, COUNT(*) AS n FROM app_entitlements WHERE app_id = ? AND revoked_at IS NULL
        AND (permanent = 1 OR valid_until > ?) GROUP BY source ORDER BY source`).bind(appId, now).all(),
    db.prepare(`SELECT COUNT(*) AS live, SUM(cancel_at_period_end) AS ending FROM subscriptions
      WHERE app_id = ? AND stripe_account = ? AND stripe_mode = ? AND status IN ${liveSubscription}`).bind(appId, account, mode).first(),
    db.prepare(`SELECT SUM(CASE WHEN checkout_state IN ${openCheckout} AND payment_status = 'unpaid' THEN 1 ELSE 0 END) AS open,
        SUM(CASE WHEN payment_status = 'paid' AND fulfillment_status <> 'fulfilled' THEN 1 ELSE 0 END) AS paid_unfulfilled,
        SUM(CASE WHEN payment_status = 'paid' THEN 1 ELSE 0 END) AS paid
      FROM orders WHERE app_id = ? AND stripe_account = ? AND stripe_mode = ?`).bind(appId, account, mode).first(),
    db.prepare(`SELECT product_id, kind, state, sale_enabled, generation FROM products WHERE app_id = ? ORDER BY product_id LIMIT 50`).bind(appId).all(),
    db.prepare(`SELECT plan_id, name, state FROM subscription_plans WHERE app_id = ? ORDER BY position, plan_id LIMIT 50`).bind(appId).all(),
    db.prepare(`SELECT c.campaign_id, c.label, c.enabled, c.benefits_json FROM signup_gift_campaigns c
      WHERE c.version = (SELECT MAX(version) FROM signup_gift_campaigns WHERE campaign_id = c.campaign_id)`).bind().all(),
    db.prepare(`SELECT g.gift_id, gc.payload_json FROM admin_gift_components gc JOIN admin_gifts g USING (gift_id)
      WHERE gc.state IN ('pending','failed') AND g.state <> 'fulfilled' LIMIT 500`).bind().all(),
    db.prepare(`SELECT COUNT(DISTINCT user_uuid) AS users, COALESCE(SUM(bytes), 0) AS bytes FROM storage_allocation_projection WHERE app_id = ?`).bind(appId).first(),
  ]);
  const enabledCampaigns = campaigns.results.filter(row => row.enabled === 1 && mentionsApp(row.benefits_json, appId));
  const pendingGifts = new Set(gifts.results.filter(row => mentionsApp(row.payload_json, appId)).map(row => row.gift_id));
  const n = value => Number(value ?? 0);
  return {
    app: { app_id: app.app_id, access_model: app.access_model, status: app.status, registry_version: app.registry_version },
    entitlements: { active: n(entitlements.active), users: n(entitlements.users), permanent: n(entitlements.permanent),
      by_source: Object.fromEntries(sources.results.map(row => [row.source, n(row.n)])) },
    subscriptions: { live: n(subscriptions.live), ending_at_period_end: n(subscriptions.ending) },
    orders: { open_checkouts: n(orders.open), paid_unfulfilled: n(orders.paid_unfulfilled), paid: n(orders.paid) },
    products: products.results.map(row => ({ ...row, sale_enabled: row.sale_enabled === 1 })),
    plans: plans.results,
    gifts: { signup_campaigns: enabledCampaigns.map(row => ({ campaign_id: row.campaign_id, label: row.label })), pending_admin_gifts: pendingGifts.size },
    storage: { users: n(storage.users), bytes: n(storage.bytes) },
    generated_at: now,
  };
}

export async function impactAdmin(path, request, env, ingress) {
  const match = /^\/v1\/admin\/catalog\/impact\/([^/]+)$/.exec(path);
  if (!match) return null;
  if (request.method !== 'GET') return apiError('method_not_allowed', 405);
  if (!appPattern.test(match[1])) return apiError('invalid_app_id', 400);
  const principal = await requireScope(request, env, ingress, 'catalog:write');
  if (principal instanceof Response) return principal;
  try {
    const impact = await appImpact(env, match[1]);
    return impact ? Response.json(impact, { headers: noStore }) : apiError('app_not_found', 404);
  } catch { return apiError('impact_unavailable', 503); }
}
