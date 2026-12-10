// AI allowance assignment. A subscription plan may carry an allowance for the 5-hour and weekly windows, measured in
// micro-dollars of AI usage (1 AI credit = US$1 = 1,000,000 units; the unit the quota object admits and settles). The person's quota
// object holds one allowance at a time, so this module derives it from the person's active subscription
// entitlements and pushes it with a monotonically increasing version:
//   - no active allowance-bearing subscription        -> 0 / 0 (allowance not included)
//   - exactly one                                       -> that plan's allowance
//   - more than one                                     -> conflict: no aggregation rule is defined, so nothing is
//                                                          pushed; the last applied allowance stays and an
//                                                          administrator decides
// Windows keep their fixed start and end (the quota object only changes limits), and Extra AI Credits are separate.
// Recomputing is idempotent: the version only increases when the target allowance changes.
import { userQuotaCall } from './quota/user-quota.mjs';

const epoch = () => Math.floor(Date.now() / 1000);
const MAX_UNITS = 1_000_000_000_000;
const validUnits = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_UNITS;

/** Validates the `ai_allowance` part of a plan's entitlement JSON. Returns undefined (absent), null (invalid) or the value. */
export function validAllowance(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const { session_units: session, weekly_units: weekly } = value;
  if (!validUnits(session) || !validUnits(weekly)) return null;
  if (!session && !weekly) return undefined;
  // The weekly window contains every 5-hour window, so a larger 5-hour allowance could never be used in full.
  if (session > weekly) return null;
  return { session_units: session, weekly_units: weekly };
}

export function planAllowance(entitlementJson) {
  try { return validAllowance(JSON.parse(entitlementJson || '{}').ai_allowance) ?? null; } catch { return null; }
}

/** Active subscription entitlements of a person, grouped by plan, with the plan's current allowance. */
async function activePlans(env, userUuid, now) {
  const { results } = await env.DB.prepare(`SELECT e.entitlement_id, e.valid_until, s.plan_id, p.entitlement_json, p.plan_group
    FROM app_entitlements e
    JOIN subscription_invoice_grants g ON g.entitlement_id = e.entitlement_id
    JOIN subscriptions s ON s.stripe_account = g.stripe_account AND s.stripe_mode = g.stripe_mode AND s.stripe_subscription_id = g.stripe_subscription_id
    JOIN subscription_plans p ON p.plan_id = s.plan_id
    WHERE e.user_uuid = ? AND e.source = 'stripe_subscription' AND e.revoked_at IS NULL AND (e.valid_until IS NULL OR e.valid_until > ?)
    ORDER BY e.valid_until DESC`).bind(userUuid, now).all();
  const plans = new Map();
  for (const row of results ?? []) {
    const allowance = planAllowance(row.entitlement_json);
    if (!allowance) continue;
    const known = plans.get(row.plan_id);
    if (!known) plans.set(row.plan_id, { plan_id: row.plan_id, allowance, valid_until: row.valid_until, entitlement_id: row.entitlement_id, platform: row.plan_group === 'ai' });
  }
  return [...plans.values()];
}

export async function computeTarget(env, userUuid, now = epoch()) {
  // The Owner account has no plans: its allowance is whatever the Owner set in Billing (owner_allowance).
  if (userUuid === 'admin') {
    const row = await env.DB.prepare('SELECT session_units, weekly_units FROM owner_allowance WHERE id = 1').first().catch(() => null);
    const allowance = row ? validAllowance({ session_units: row.session_units, weekly_units: row.weekly_units }) : undefined;
    return allowance ? { kind: 'plan', session: allowance.session_units, weekly: allowance.weekly_units, plan_id: 'owner-settings', entitlement_id: null, valid_until: null }
      : { kind: 'none', session: 0, weekly: 0, plan_id: null, entitlement_id: null, valid_until: null };
  }
  const all = await activePlans(env, userUuid, now);
  // A platform AI plan (one per person) takes precedence over allowances left on older App plans.
  const plans = all.some(p => p.platform) ? all.filter(p => p.platform) : all;
  if (!plans.length) return { kind: 'none', session: 0, weekly: 0, plan_id: null, entitlement_id: null, valid_until: null };
  if (plans.length > 1) return { kind: 'conflict', plans: plans.map(p => ({ plan_id: p.plan_id, ...p.allowance, valid_until: p.valid_until })) };
  const [plan] = plans;
  return { kind: 'plan', session: plan.allowance.session_units, weekly: plan.allowance.weekly_units,
    plan_id: plan.plan_id, entitlement_id: plan.entitlement_id, valid_until: plan.valid_until };
}

async function save(env, userUuid, row) {
  await env.DB.prepare(`INSERT INTO ai_allowance_assignments (user_uuid,version,session_units,weekly_units,source_plan_id,source_entitlement_id,
      valid_until,state,detail_json,applied_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(user_uuid) DO UPDATE SET version=excluded.version, session_units=excluded.session_units, weekly_units=excluded.weekly_units,
      source_plan_id=excluded.source_plan_id, source_entitlement_id=excluded.source_entitlement_id, valid_until=excluded.valid_until,
      state=excluded.state, detail_json=excluded.detail_json, applied_at=excluded.applied_at, updated_at=excluded.updated_at`)
    .bind(userUuid, row.version, row.session_units, row.weekly_units, row.source_plan_id, row.source_entitlement_id, row.valid_until,
      row.state, JSON.stringify(row.detail ?? {}), row.applied_at ?? null, row.updated_at).run();
}

async function push(env, userUuid, version, session, weekly, now) {
  const response = await userQuotaCall(env, userUuid, 'plan', { version, session, weekly, now }).catch(() => null);
  if (!response) return { ok: false, code: 'quota_unavailable' };
  const body = await response.json().catch(() => ({}));
  return response.ok ? { ok: true } : { ok: false, code: body.code || 'quota_error', status: response.status };
}

/** Recomputes and applies a person's allowance. Safe to call on every subscription event; never throws. */
export async function syncAiAllowance(env, userUuid, now = epoch()) {
  try {
    const target = await computeTarget(env, userUuid, now);
    const current = await env.DB.prepare('SELECT * FROM ai_allowance_assignments WHERE user_uuid=?').bind(userUuid).first();
    if (target.kind === 'conflict') {
      await save(env, userUuid, { version: current?.version ?? 1, session_units: current?.session_units ?? 0, weekly_units: current?.weekly_units ?? 0,
        source_plan_id: current?.source_plan_id ?? null, source_entitlement_id: current?.source_entitlement_id ?? null,
        valid_until: Math.min(...target.plans.map(p => p.valid_until ?? Number.MAX_SAFE_INTEGER)), state: 'conflict',
        detail: { reason: 'multiple_subscription_allowances', plans: target.plans }, applied_at: current?.applied_at, updated_at: now });
      return { state: 'conflict' };
    }
    if (!current && target.kind === 'none') return { state: 'none' };
    const unchanged = current && current.session_units === target.session && current.weekly_units === target.weekly;
    let version = unchanged ? current.version : (current?.version ?? 0) + 1;
    const base = { session_units: target.session, weekly_units: target.weekly, source_plan_id: target.plan_id,
      source_entitlement_id: target.entitlement_id, valid_until: target.valid_until, updated_at: now };
    if (unchanged && current.state === 'applied') {
      if (current.valid_until !== target.valid_until || current.source_entitlement_id !== target.entitlement_id) {
        await save(env, userUuid, { ...base, version, state: 'applied', detail: {}, applied_at: current.applied_at });
      }
      return { state: 'applied', version, changed: false };
    }
    await save(env, userUuid, { ...base, version, state: 'pending', detail: {}, applied_at: current?.applied_at });
    let pushed = await push(env, userUuid, version, target.session, target.weekly, now);
    // The quota object already holds this version with other limits (an earlier push whose record was lost): move on.
    if (!pushed.ok && pushed.code === 'plan_conflict') {
      version += 1;
      await save(env, userUuid, { ...base, version, state: 'pending', detail: {}, applied_at: current?.applied_at });
      pushed = await push(env, userUuid, version, target.session, target.weekly, now);
    }
    if (!pushed.ok) {
      await save(env, userUuid, { ...base, version, state: 'pending', detail: { last_error: pushed.code }, applied_at: current?.applied_at });
      return { state: 'pending', version, error: pushed.code };
    }
    await save(env, userUuid, { ...base, version, state: 'applied', detail: {}, applied_at: now });
    return { state: 'applied', version, changed: true };
  } catch (error) {
    return { state: 'error', error: String(error?.message || error).slice(0, 120) };
  }
}

/** A plan's allowance changed: recompute everyone whose allowance came from it. */
export async function markPlanForRecompute(env, planId) {
  await env.DB.prepare("UPDATE ai_allowance_assignments SET state='pending', updated_at=? WHERE source_plan_id=? AND state='applied'")
    .bind(epoch(), planId).run();
}

/** Scheduled: pushes pending assignments, recomputes expired and conflicting ones, and backfills people who have an
 * allowance-bearing subscription but no assignment yet. */
export async function resumeAiAllowances(env, limit = 25, now = epoch()) {
  const { results } = await env.DB.prepare(`SELECT user_uuid FROM ai_allowance_assignments
      WHERE state IN ('pending','conflict') OR (valid_until IS NOT NULL AND valid_until <= ? AND (session_units > 0 OR weekly_units > 0))
    UNION
    SELECT DISTINCT e.user_uuid FROM app_entitlements e
      JOIN subscription_invoice_grants g ON g.entitlement_id = e.entitlement_id
      JOIN subscriptions s ON s.stripe_account = g.stripe_account AND s.stripe_mode = g.stripe_mode AND s.stripe_subscription_id = g.stripe_subscription_id
      JOIN subscription_plans p ON p.plan_id = s.plan_id
      WHERE e.source = 'stripe_subscription' AND e.revoked_at IS NULL AND (e.valid_until IS NULL OR e.valid_until > ?)
        AND json_extract(p.entitlement_json, '$.ai_allowance') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ai_allowance_assignments a WHERE a.user_uuid = e.user_uuid)
    LIMIT ?`).bind(now, now, limit).all().catch(() => ({ results: [] }));
  const outcomes = [];
  for (const row of results ?? []) outcomes.push({ user_uuid: row.user_uuid, ...await syncAiAllowance(env, row.user_uuid, now) });
  return outcomes;
}

export async function allowanceAssignment(env, userUuid) {
  const row = await env.DB.prepare('SELECT * FROM ai_allowance_assignments WHERE user_uuid=?').bind(userUuid).first().catch(() => null);
  if (!row) return null;
  let detail = {};
  try { detail = JSON.parse(row.detail_json || '{}'); } catch {}
  return { version: row.version, session_units: row.session_units, weekly_units: row.weekly_units, source_plan_id: row.source_plan_id,
    valid_until: row.valid_until, state: row.state, detail, applied_at: row.applied_at, updated_at: row.updated_at };
}
