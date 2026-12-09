// Automatic gifts: a rule gives a saved gift (its current version) when a trigger event happens.
//   Triggers  app_purchase (target App), registration, subscription (target plan; first payment or every paid period),
//             product_purchase (target custom product)
//   Who       new-account rules can be limited by how the account was created and its email (account-criteria.mjs)
//   Limits    max_deliveries (a delivery reserves one atomically; reaching it ends the rule), optional start/end dates
//   Control   pause, resume, edit (name, maximum, dates), end
// Events are recorded with what caused them (triggerEventStatement in the same write), so none is lost; a rule delivers
// once per event even if the event is processed again. Gifts from an order are revoked when the order is fully refunded.
import { apiError, noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { createGift, fulfillGift, normalizeComponents } from './gifts.mjs';
import { resolveExpiry } from './gift-library.mjs';
import { revokeGift } from './gift-revoke.mjs';
import { matchesCriteria, normalizeCriteria } from './account-criteria.mjs';

const json = (value, status = 200) => Response.json(value, { status, headers: noStore });
const epoch = () => Math.floor(Date.now() / 1000);
const kinds = ['app_purchase', 'registration', 'subscription', 'product_purchase'];
const templatePattern = /^gt_[a-f0-9]{32}$/;
const rulePattern = /^gr_[a-f0-9]{32}$/;
const validReason = value => typeof value === 'string' && value.trim().length >= 3 && value.length <= 300;
const optionalTime = value => value === null || value === undefined || (Number.isSafeInteger(value) && value > 0 && value < 8_000_000_000);

/** Statement recording a trigger event; idempotent per event key. */
export function triggerEventStatement(db, { key, kind, target = null, userUuid, orderId = null, firstPayment = false, signupMethod = null, email = null }) {
  return db.prepare(`INSERT INTO gift_trigger_events (event_key, kind, target, user_uuid, order_id, first_payment, signup_method, email) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(event_key) DO NOTHING`).bind(key, kind, target, userUuid, orderId, firstPayment ? 1 : 0, signupMethod, email);
}

async function audit(env, actor, action, target, reason, detail) {
  await env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), actor, action, null, target, reason ?? null, detail ? JSON.stringify(detail) : null).run();
}

// ---- delivery ----
async function deliver(env, rule, event) {
  const template = await env.DB.prepare(`SELECT t.template_id, t.state, v.version, v.components_json FROM gift_templates t
    JOIN gift_template_versions v ON v.template_id = t.template_id AND v.version = t.current_version WHERE t.template_id = ?`).bind(rule.template_id).first();
  if (!template || template.state !== 'active') return 'skipped';
  const normalized = await normalizeComponents(env, resolveExpiry(JSON.parse(template.components_json)), epoch());
  if (normalized.error) return 'skipped';
  const created = await createGift(env, { commandKey: `rule:${rule.rule_id}:${event.event_key}`, targetUuid: event.user_uuid, operator: 'gift_rule',
    reason: 'Automatic gift: ' + rule.name, components: normalized.components, source: 'gift_rule',
    meta: { templateId: template.template_id, templateVersion: template.version, originRef: event.order_id ? 'order:' + event.order_id : event.event_key } });
  if (created.conflict) throw new Error('idempotency_conflict');
  await env.DB.prepare('UPDATE gift_rule_deliveries SET gift_id = ? WHERE rule_id = ? AND event_key = ? AND gift_id IS NULL').bind(created.giftId, rule.rule_id, event.event_key).run();
  await fulfillGift(env, created.giftId);
  return 'delivered';
}

/** Active rules an event qualifies for (trigger, target, dates, subscription mode and, for new accounts, conditions). */
export async function rulesForEvent(env, event) {
  const { results: rules } = await env.DB.prepare(`SELECT * FROM gift_rules WHERE trigger_kind = ? AND state = 'active'
    AND (trigger_target IS NULL OR trigger_target = ?) AND (starts_at IS NULL OR starts_at <= ?) AND (ends_at IS NULL OR ends_at > ?)
    AND (trigger_kind <> 'subscription' OR subscription_mode = 'every' OR ? = 1)`)
    .bind(event.kind, event.target, event.created_at, event.created_at, event.first_payment).all();
  return rules.filter(rule => rule.trigger_kind !== 'registration' || matchesCriteria(rule.criteria_json, event));
}

async function processEvent(env, event) {
  for (const rule of await rulesForEvent(env, event)) {
    // Reserve one delivery: the event row is inserted only while the rule has room, and the count moves with it.
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO gift_rule_deliveries (rule_id, event_key, user_uuid) SELECT ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM gift_rules WHERE rule_id = ? AND state = 'active' AND delivered < max_deliveries) ON CONFLICT DO NOTHING`)
        .bind(rule.rule_id, event.event_key, event.user_uuid, rule.rule_id),
      env.DB.prepare(`UPDATE gift_rules SET delivered = delivered + 1, state = CASE WHEN delivered + 1 >= max_deliveries THEN 'ended' ELSE state END,
        updated_at = unixepoch() WHERE rule_id = ? AND changes() = 1`).bind(rule.rule_id),
    ]);
    const reserved = await env.DB.prepare('SELECT gift_id FROM gift_rule_deliveries WHERE rule_id = ? AND event_key = ?').bind(rule.rule_id, event.event_key).first();
    if (reserved && !reserved.gift_id) await deliver(env, rule, event);
  }
}

/** Processes recorded trigger events (right after they happen, and from the scheduled run). */
export async function processTriggerEvents(env, limit = 25) {
  const { results } = await env.DB.prepare(`SELECT * FROM gift_trigger_events WHERE processed_at IS NULL AND attempts < 8
    ORDER BY created_at LIMIT ?`).bind(limit).all();
  for (const event of results) {
    try {
      await processEvent(env, event);
      // The email was needed only to match rules.
      await env.DB.prepare('UPDATE gift_trigger_events SET processed_at = unixepoch(), attempts = attempts + 1, email = NULL WHERE event_key = ?').bind(event.event_key).run();
    } catch {
      await env.DB.prepare('UPDATE gift_trigger_events SET attempts = attempts + 1 WHERE event_key = ?').bind(event.event_key).run();
    }
  }
  // Deliveries reserved but not yet given (for example after a failure).
  const { results: pending } = await env.DB.prepare(`SELECT d.rule_id, d.event_key, e.user_uuid, e.order_id, r.* FROM gift_rule_deliveries d
    JOIN gift_trigger_events e ON e.event_key = d.event_key JOIN gift_rules r ON r.rule_id = d.rule_id
    WHERE d.gift_id IS NULL AND d.created_at < unixepoch() - 60 LIMIT 10`).bind().all();
  for (const row of pending) {
    try { await deliver(env, row, { event_key: row.event_key, user_uuid: row.user_uuid, order_id: row.order_id }); } catch { /* Next run. */ }
  }
}

/** A fully refunded order: gifts it triggered (automatic and custom product gifts) are revoked. */
export async function revokeOrderGifts(env, orderId) {
  const { results } = await env.DB.prepare(`SELECT gift_id FROM admin_gifts WHERE origin_ref = ? AND source IN ('gift_rule','gift_product') AND state <> 'revoked'`)
    .bind('order:' + orderId).all();
  for (const row of results) {
    try { await revokeGift(env, row.gift_id, { actor: 'refund', reason: 'Order fully refunded' }); } catch { /* The scheduled run continues revocations. */ }
  }
  return results.length;
}

// ---- administration ----
async function validTarget(env, kind, target) {
  if (kind === 'registration') return target === null || target === undefined;
  if (typeof target !== 'string' || !target) return false;
  if (kind === 'app_purchase') return Boolean(await env.DB.prepare(`SELECT 1 AS ok FROM registered_apps WHERE app_id = ? AND access_model = 'lifetime'`).bind(target).first());
  if (kind === 'subscription') return Boolean(await env.DB.prepare('SELECT 1 AS ok FROM subscription_plans WHERE plan_id = ?').bind(target).first());
  return Boolean(await env.DB.prepare(`SELECT 1 AS ok FROM products WHERE product_id = ? AND kind = 'gift_bundle'`).bind(target).first());
}

async function listRules(env) {
  const { results } = await env.DB.prepare(`SELECT r.*, (SELECT name FROM gift_templates t WHERE t.template_id = r.template_id) AS template_name,
      (SELECT current_version FROM gift_templates t WHERE t.template_id = r.template_id) AS template_version,
      (SELECT name FROM products p WHERE p.product_id = r.trigger_target) AS product_name,
      (SELECT name FROM subscription_plans s WHERE s.plan_id = r.trigger_target) AS plan_name
    FROM gift_rules r ORDER BY CASE r.state WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, r.created_at DESC LIMIT 200`).bind().all();
  return json({ items: results });
}

async function createRule(env, principal, body) {
  if (typeof body?.name !== 'string' || !body.name.trim() || body.name.trim().length > 80) return apiError('invalid_rule_name', 400);
  if (!validReason(body.reason)) return apiError('reason_required', 400);
  if (!templatePattern.test(body.template_id ?? '')) return apiError('gift_template_not_found', 404);
  const template = await env.DB.prepare('SELECT state FROM gift_templates WHERE template_id = ?').bind(body.template_id).first();
  if (!template) return apiError('gift_template_not_found', 404);
  if (template.state !== 'active') return apiError('gift_template_archived', 409);
  if (!kinds.includes(body.trigger_kind)) return apiError('invalid_trigger', 400);
  const target = body.trigger_kind === 'registration' ? null : body.trigger_target;
  if (!await validTarget(env, body.trigger_kind, target)) return apiError('invalid_trigger_target', 400);
  const mode = body.trigger_kind === 'subscription' ? body.subscription_mode : null;
  if (body.trigger_kind === 'subscription' && !['first', 'every'].includes(mode)) return apiError('invalid_subscription_mode', 400);
  if (!Number.isSafeInteger(body.max_deliveries) || body.max_deliveries < 1 || body.max_deliveries > 1_000_000) return apiError('invalid_max_deliveries', 400);
  if (!optionalTime(body.starts_at) || !optionalTime(body.ends_at) || (body.ends_at && body.ends_at <= Math.max(epoch(), body.starts_at ?? 0))) return apiError('invalid_rule_dates', 400);
  const checked = body.trigger_kind === 'registration' ? normalizeCriteria(body.criteria) : { criteria: null };
  if (checked.error) return apiError(checked.error, 400);
  const ruleId = 'gr_' + crypto.randomUUID().replaceAll('-', '');
  await env.DB.prepare(`INSERT INTO gift_rules (rule_id,name,template_id,trigger_kind,trigger_target,subscription_mode,max_deliveries,starts_at,ends_at,created_by,reason,criteria_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(ruleId, body.name.trim(), body.template_id, body.trigger_kind, target ?? null, mode, body.max_deliveries,
    body.starts_at ?? null, body.ends_at ?? null, principal.userUuid, body.reason.trim(), checked.criteria ? JSON.stringify(checked.criteria) : null).run();
  await audit(env, principal.userUuid, 'gift_rule.create', ruleId, body.reason.trim(), { trigger: body.trigger_kind, target, max: body.max_deliveries, criteria: checked.criteria });
  return json({ rule_id: ruleId }, 201);
}

async function changeRule(env, principal, ruleId, action, body) {
  if (!validReason(body?.reason)) return apiError('reason_required', 400);
  const rule = await env.DB.prepare('SELECT * FROM gift_rules WHERE rule_id = ?').bind(ruleId).first();
  if (!rule) return apiError('gift_rule_not_found', 404);
  if (rule.state === 'ended' && action !== 'update') return apiError('gift_rule_ended', 409);
  let criteriaJson = rule.criteria_json;
  if (action === 'pause' || action === 'end') {
    await env.DB.prepare(`UPDATE gift_rules SET state = ?, updated_at = unixepoch() WHERE rule_id = ?`).bind(action === 'pause' ? 'paused' : 'ended', ruleId).run();
  } else if (action === 'resume') {
    if (rule.delivered >= rule.max_deliveries) return apiError('gift_rule_exhausted', 409);
    await env.DB.prepare(`UPDATE gift_rules SET state = 'active', updated_at = unixepoch() WHERE rule_id = ? AND state = 'paused'`).bind(ruleId).run();
  } else {
    const name = body.name === undefined ? rule.name : body.name;
    const max = body.max_deliveries === undefined ? rule.max_deliveries : body.max_deliveries;
    const starts = body.starts_at === undefined ? rule.starts_at : body.starts_at;
    const ends = body.ends_at === undefined ? rule.ends_at : body.ends_at;
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) return apiError('invalid_rule_name', 400);
    if (!Number.isSafeInteger(max) || max < Math.max(1, rule.delivered) || max > 1_000_000) return apiError('invalid_max_deliveries', 400);
    if (!optionalTime(starts) || !optionalTime(ends) || (ends && starts && ends <= starts)) return apiError('invalid_rule_dates', 400);
    if (rule.state === 'ended' && !(max > rule.delivered)) return apiError('gift_rule_ended', 409);
    if (body.criteria !== undefined) {
      if (rule.trigger_kind !== 'registration') return apiError('invalid_rule_criteria', 400);
      const checked = normalizeCriteria(body.criteria);
      if (checked.error) return apiError(checked.error, 400);
      criteriaJson = checked.criteria ? JSON.stringify(checked.criteria) : null;
    }
    // Raising the maximum of a rule that ended by reaching it lets it continue (paused, to be resumed on purpose).
    const state = rule.state === 'ended' ? 'paused' : rule.state;
    await env.DB.prepare(`UPDATE gift_rules SET name = ?, max_deliveries = ?, starts_at = ?, ends_at = ?, state = ?, criteria_json = ?, updated_at = unixepoch() WHERE rule_id = ?`)
      .bind(name.trim(), max, starts ?? null, ends ?? null, state, criteriaJson, ruleId).run();
  }
  await audit(env, principal.userUuid, 'gift_rule.' + action, ruleId, body.reason.trim(), action === 'update' ? { max: body.max_deliveries, starts_at: body.starts_at, ends_at: body.ends_at, criteria: body.criteria === undefined ? undefined : JSON.parse(criteriaJson ?? 'null') } : null);
  return json(await env.DB.prepare('SELECT * FROM gift_rules WHERE rule_id = ?').bind(ruleId).first());
}

async function deliveries(env, ruleId) {
  const { results } = await env.DB.prepare(`SELECT d.event_key, d.user_uuid, d.gift_id, d.created_at, g.state AS gift_state FROM gift_rule_deliveries d
    LEFT JOIN admin_gifts g ON g.gift_id = d.gift_id WHERE d.rule_id = ? ORDER BY d.created_at DESC LIMIT 500`).bind(ruleId).all();
  return json({ items: results });
}

export async function giftRulesAdmin(path, request, env, principal) {
  const match = /^\/v1\/admin\/gift-rules(?:\/(gr_[a-f0-9]{32})(?:\/(pause|resume|end|deliveries))?)?$/.exec(path);
  if (!match) return apiError('not_found', 404);
  const [, ruleId, action] = match;
  if (request.method === 'GET') {
    if (!ruleId) return listRules(env);
    if (action === 'deliveries') return deliveries(env, ruleId);
    return apiError('method_not_allowed', 405);
  }
  if (request.method !== 'POST' || action === 'deliveries') return apiError('method_not_allowed', 405);
  // Room for the email criteria (up to 200 addresses and 100 domains).
  const body = await readJsonBody(request, 65536);
  if (!ruleId) return createRule(env, principal, body);
  return changeRule(env, principal, ruleId, action ?? 'update', body);
}
