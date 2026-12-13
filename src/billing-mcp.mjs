// Account-wide Billing MCP resource (design/mcp-authorization 15 §5; decisions D14–D18).
// An independently authorized protected resource of AuthCenter: `https://<billing host>/mcp`. Read-only tools reuse the
// same internal functions as /v1/me/*. No tool buys, pays, redeems, resets quotas, changes plans or administers.
// AI windows are percentages only (D15); transactions exclude receipts, addresses and payment details (D16);
// Reset Cards are availability only (D18).
import { entitlements as accountEntitlements } from './account-data.mjs';
import { windowView } from './app-billing.mjs';
import { meterSummary } from './operations.mjs';
import { userQuotaCall } from './quota/user-quota.mjs';
import { storageLimit } from './storage-control.mjs';
import { storageStatus } from './storage-overage.mjs';
import { createMcpServer, protectedResourceMetadata, resourceConfigLoader, submitManifest } from '../packages/mcp-auth/dist/index.js';

const UNITS_PER_CREDIT = 1_000_000;
const text = (en, d, ja = en, dj = d) => ({ en: { title: en, description: d }, ja: { title: ja, description: dj } });

export function billingResource(env) {
  return `https://${env.PUBLIC_HOST || 'billing.example.invalid'}/mcp`;
}

/** The Billing resource's capability manifest: read-only actions only (validator rule for the Billing App). */
export function billingManifest(env) {
  const scope = (cap, risk, en, d, ja, dj, initial = false) => ({ name: `billing:${cap}:read`, major: 1, data_class: 'private', risk, initial, text: text(en, d, ja, dj) });
  const tool = (name, title, cap) => ({ name, title, required_scopes: { all: [`billing:${cap}:read`] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, status_check: cap === 'transactions' ? 'cached' : 'none' });
  return {
    manifest_version: 1, app_id: 'billing', resource: billingResource(env), billing_tools: [],
    scopes: [
      scope('entitlements', 'medium', 'View your App access', 'Which Apps you can use and until when.', 'アプリの利用権を表示', '利用できるアプリと期限。', true),
      scope('subscriptions', 'medium', 'View your subscriptions', 'Plans, status and renewal dates of your subscriptions.', 'サブスクリプションを表示', 'プラン、状態、更新日。'),
      scope('allowance', 'medium', 'View your AI allowance', 'AI usage windows as percentages with reset times, and your AI Credits.', 'AI 利用枠を表示', 'AI 利用枠の割合とリセット時刻、AI クレジット。'),
      scope('reset_cards', 'medium', 'View your Reset Cards', 'How many Reset Cards you have, what they apply to and when they expire. Cannot redeem them.', 'リセットカードを表示', '枚数、対象、期限。引き換えはできません。'),
      scope('storage', 'medium', 'View your storage', 'Total capacity, used and remaining storage.', 'ストレージを表示', '容量、使用量、残り。'),
      scope('meters', 'medium', 'View your usage meters', 'Limits, usage and remaining amounts of App meters.', '利用メーターを表示', 'メーターの上限、使用量、残り。'),
      scope('usage', 'medium', 'View your usage history', 'Usage history across your Apps. AI usage is shown as request counts only.', '利用履歴を表示', 'アプリ全体の利用履歴。AI はリクエスト数のみ。'),
      scope('transactions', 'high', 'View your transactions', 'Dates, items, amounts and status of your purchases. No receipts or payment details.', '取引履歴を表示', '購入の日付、品目、金額、状態。領収書や支払い情報は含みません。'),
    ],
    tools: [
      tool('billing_entitlements', 'App access', 'entitlements'), tool('billing_subscriptions', 'Subscriptions', 'subscriptions'),
      tool('billing_allowance', 'AI allowance', 'allowance'), tool('billing_reset_cards', 'Reset Cards', 'reset_cards'),
      tool('billing_storage', 'Storage', 'storage'), tool('billing_meters', 'Usage meters', 'meters'),
      tool('billing_usage_history', 'Usage history', 'usage'), tool('billing_transactions', 'Transactions', 'transactions'),
    ],
  };
}

const resetApplies = { session: ['5-hour AI window'], weekly: ['weekly AI window'], full: ['5-hour AI window', 'weekly AI window'], forgiveness: ['an exhausted AI window, once'] };

function personal(ctx) {
  if (ctx.token.sub === 'admin') throw new Error('personal_account_required: the platform administrator account has no personal Billing data.');
  return ctx.token.sub;
}

function tools(env) {
  const empty = { type: 'object', properties: {}, additionalProperties: false };
  return [
    { name: 'billing_entitlements', description: 'Lists the Apps this account can use, how access was obtained and until when.', inputSchema: empty,
      handler: async (_a, ctx) => {
        const response = await accountEntitlements(env, personal(ctx));
        const { items } = await response.json();
        return { items: items.map(i => ({ app_id: i.app_id, app_name: i.app_name, access_model: i.access_model, source: i.source, permanent: i.permanent, valid_until: i.valid_until ?? null })) };
      } },
    { name: 'billing_subscriptions', description: 'Lists subscriptions with plan, status, current period end and renewal settings.', inputSchema: empty,
      handler: async (_a, ctx) => {
        const { results } = await env.DB.prepare(`SELECT s.app_id, p.name AS plan_name, s.status, s.current_period_end, s.cancel_at_period_end,
            (SELECT name FROM subscription_plans x WHERE x.plan_id=s.pending_plan_id) AS pending_plan_name, r.billing_interval AS interval, r.unit_amount, r.currency
          FROM subscriptions s JOIN subscription_plans p ON p.plan_id=s.plan_id
          LEFT JOIN prices r ON r.stripe_price_id=s.stripe_price_id AND r.stripe_account=s.stripe_account AND r.stripe_mode=s.stripe_mode
          WHERE s.user_uuid=? ORDER BY s.updated_at DESC LIMIT 50`).bind(personal(ctx)).all();
        return { items: results.map(r => ({ app_id: r.app_id, plan_name: r.plan_name, status: r.status, current_period_end: r.current_period_end ?? null,
          cancel_at_period_end: r.cancel_at_period_end === 1, pending_plan_name: r.pending_plan_name ?? null, interval: r.interval ?? null,
          price: r.unit_amount ? { amount_minor: r.unit_amount, currency: r.currency } : null })) };
      } },
    { name: 'billing_allowance', description: 'AI usage windows (5-hour and weekly) as percentages with reset times, and AI Credits. Absolute window amounts are never disclosed.', inputSchema: empty,
      handler: async (_a, ctx) => {
        const response = await userQuotaCall(env, personal(ctx), 'snapshot', {});
        const snapshot = await response.json();
        const units = Number(snapshot?.extra_credits?.available ?? 0);
        return { session: windowView(snapshot?.session), weekly: windowView(snapshot?.weekly),
          credits_available: Number.isFinite(units) ? Math.floor(units / UNITS_PER_CREDIT * 100) / 100 : null, allow_extra_usage: snapshot?.allow_extra_usage === true };
      } },
    { name: 'billing_reset_cards', description: 'Reset Card availability, what each card applies to, expiry and conditions. Read-only: cards cannot be redeemed here.', inputSchema: empty,
      handler: async (_a, ctx) => {
        const response = await userQuotaCall(env, personal(ctx), 'reset-list', {});
        const { items = [] } = await response.json();
        const available = items.filter(i => i.state === 'available');
        return { available: available.length,
          cards: items.slice(0, 50).map(i => ({ kind: i.kind, state: i.state, applies_to: resetApplies[i.kind] ?? [], expires_at: i.expires_at ?? null, issued_at: i.issued_at ?? null })),
          conditions: ['A card resets only the AI window it applies to.', 'Expired, redeemed or revoked cards cannot be used.', 'Redeem cards in the Billing workspace; agents cannot redeem them.'],
          manage_url: `https://${env.PUBLIC_HOST}/user` };
      } },
    { name: 'billing_storage', description: 'Total storage capacity, used, reserved and remaining, and any over-limit state.', inputSchema: empty,
      handler: async (_a, ctx) => {
        const user = personal(ctx);
        const limit = await storageLimit(env, user);
        const summary = await (await userQuotaCall(env, user, 'storage-meter-summary', { limit })).json();
        const over = await storageStatus(env, user);
        return { limit_bytes: limit, used_bytes: summary.used_bytes ?? 0, reserved_bytes: summary.reserved_bytes ?? 0, available_bytes: summary.available_bytes ?? 0,
          over_limit: over.over ? { state: over.state, deadline_at: over.deadline_at, over_bytes: over.over_bytes } : null };
      } },
    { name: 'billing_meters', description: 'Usage meters across Apps with limit, used, reserved and available amounts.', inputSchema: empty,
      handler: async (_a, ctx) => ({ items: (await meterSummary(env, personal(ctx))).map(m => ({ app_id: m.app_id, meter_code: m.meter_code, display_name: m.display_name,
        unit: m.unit, limit: m.limit ?? null, used: m.used ?? null, reserved: m.reserved ?? null, available: m.available ?? null })) }) },
    { name: 'billing_usage_history', description: 'Daily usage across Apps for up to 90 days. AI usage is request counts only.',
      inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 90 } }, additionalProperties: false },
      handler: async (args, ctx) => {
        const days = Math.max(1, Math.min(90, Number(args?.days) || 30));
        const from = Math.floor(Date.now() / 1000) - days * 86400;
        const { results } = await env.DB.prepare(`SELECT (bucket/86400)*86400 AS day, app_id, model_code, SUM(requests) AS requests, SUM(succeeded) AS succeeded, SUM(failed) AS failed
          FROM ai_usage_hours WHERE user_uuid=? AND bucket>=? GROUP BY day, app_id, model_code ORDER BY day LIMIT 2000`).bind(personal(ctx), from).all();
        return { days, ai: results.map(r => ({ day: new Date(r.day * 1000).toISOString().slice(0, 10), app_id: r.app_id, model: r.model_code, requests: r.requests, succeeded: r.succeeded, failed: r.failed })) };
      } },
    { name: 'billing_transactions', description: 'Purchases with date, item, amount, currency, payment and refund status. No receipts, addresses or payment-method details.',
      inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } }, additionalProperties: false },
      handler: async (args, ctx) => {
        const limit = Math.max(1, Math.min(100, Number(args?.limit) || 25));
        const { results } = await env.DB.prepare(`SELECT o.order_id, o.created_at, o.app_id, o.order_kind, o.currency, o.unit_amount, o.payment_status, o.checkout_state,
            (SELECT name FROM products p WHERE p.product_id=o.product_id ORDER BY p.generation DESC LIMIT 1) AS item,
            (SELECT COALESCE(SUM(amount),0) FROM stripe_refunds f WHERE f.order_id=o.order_id AND f.status='succeeded') AS refunded,
            (SELECT COUNT(*) FROM stripe_disputes d WHERE d.order_id=o.order_id) AS disputes
          FROM orders o WHERE o.user_uuid=? AND o.checkout_state IN ('complete','held') ORDER BY o.created_at DESC LIMIT ?`).bind(personal(ctx), limit).all();
        return { items: results.map(r => ({ reference: 'ord_' + String(r.order_id).slice(-10), date: new Date(r.created_at * 1000).toISOString(), app_id: r.app_id,
          item: r.item ?? null, kind: r.order_kind, amount_minor: r.unit_amount, currency: r.currency, payment_status: r.payment_status,
          refund_status: r.refunded > 0 ? (r.refunded >= r.unit_amount ? 'refunded' : 'partially_refunded') : 'none', disputed: r.disputes > 0 })),
          note: 'Receipts and payment details are available only in the Billing workspace.' };
      } },
  ];
}

let server = null; let configLoader = null;
function authFetch(env) {
  return (url, init) => (env.AUTH_SERVICE ? env.AUTH_SERVICE.fetch(new Request(url, init)) : fetch(url, init));
}

function setup(env) {
  if (server) return server;
  const issuer = env.AUTH_SERVER_ORIGIN;
  configLoader = resourceConfigLoader({ issuer, appId: 'billing', serviceCredential: env.BILLING_AUTH_SERVICE_TOKEN, resource: billingResource(env), fetch: authFetch(env) });
  server = createMcpServer({ name: 'Aryuki Billing', version: '1.0.0', issuer, appId: 'billing', serviceCredential: env.BILLING_AUTH_SERVICE_TOKEN,
    config: configLoader, tools: tools(env), fetch: authFetch(env),
    instructions: 'Read-only Billing information for the signed-in account. Purchases, payments, redemptions and plan changes happen only in the Billing workspace.' });
  return server;
}

export async function billingMcpRoute(url, request, env, ctx) {
  if (!env.AUTH_SERVER_ORIGIN || !env.BILLING_AUTH_SERVICE_TOKEN) return null;
  if (url.pathname === '/.well-known/oauth-protected-resource/mcp' || url.pathname === '/.well-known/oauth-protected-resource') {
    setup(env);
    const config = await configLoader();
    return Response.json(protectedResourceMetadata({ config, issuer: env.AUTH_SERVER_ORIGIN, name: 'Aryuki Billing', documentation: `https://${env.PUBLIC_HOST}/dev/docs` }),
      { headers: { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } });
  }
  if (url.pathname !== '/mcp') return null;
  return setup(env)(request, p => ctx?.waitUntil?.(p));
}

/** Scheduled: submit the Billing manifest (AuthCenter ignores unchanged resubmissions). */
export async function syncBillingManifest(env) {
  if (!env.AUTH_SERVER_ORIGIN || !env.BILLING_AUTH_SERVICE_TOKEN || !env.PUBLIC_HOST) return null;
  return submitManifest({ issuer: env.AUTH_SERVER_ORIGIN, appId: 'billing', serviceCredential: env.BILLING_AUTH_SERVICE_TOKEN, manifest: billingManifest(env), fetch: authFetch(env) }).catch(() => null);
}
