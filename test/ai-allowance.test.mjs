import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { UserQuota } from '../src/quota/user-quota.mjs';
import { computeTarget, markPlanForRecompute, resumeAiAllowances, syncAiAllowance, validAllowance } from '../src/ai-allowance.mjs';

// Subscription AI allowance lifecycle against every Billing migration and a real UserQuota object (node:sqlite).
function d1(sqlite) {
  const statement = (sql, args = []) => ({
    sql, args,
    bind(...values) { return statement(sql, values); },
    async first() { return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { return { results: sqlite.prepare(sql).all(...args) }; },
    async run() { return { meta: sqlite.prepare(sql).run(...args) }; },
  });
  return { prepare: sql => statement(sql), async batch(list) { return list.map(item => ({ meta: sqlite.prepare(item.sql).run(...item.args) })); } };
}

function fixture() {
  // Foreign keys off: the fixture inserts the rows this module reads without building orders and products.
  const sqlite = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(file, dir), 'utf8'));
  sqlite.exec(`INSERT INTO registered_apps (app_id,registry_version,access_model,status) VALUES ('scribe',1,'subscription','active'),('studio',1,'subscription','active')`);
  const objects = new Map();
  let available = true;
  const USER_QUOTA = {
    idFromName: name => name,
    get(name) {
      if (!objects.has(name)) {
        const db = new DatabaseSync(':memory:');
        const storage = { sql: { exec(query, ...values) { const prepared = db.prepare(query); return { toArray: () => prepared.all(...values) }; } },
          transactionSync(work) { db.exec('BEGIN'); try { const r = work(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
        objects.set(name, new UserQuota({ storage }));
      }
      const object = objects.get(name);
      return { fetch: request => available ? object.fetch(request) : Promise.reject(new Error('durable object unavailable')) };
    },
  };
  const env = { DB: d1(sqlite), USER_QUOTA };
  const plan = (id, app, allowance) => sqlite.prepare(`INSERT INTO subscription_plans (plan_id,app_id,plan_code,name,version,state,entitlement_json,created_by,updated_by)
    VALUES (?,?,?,?,1,'active',?,'admin','admin')`).run(id, app, id, id, JSON.stringify(allowance ? { ai_allowance: allowance } : {}));
  const subscribe = (user, subId, planId, app) => sqlite.prepare(`INSERT INTO subscriptions (stripe_account,stripe_mode,stripe_subscription_id,order_id,user_uuid,app_id,plan_id,
    stripe_customer_id,stripe_price_id,status,current_period_end,provider_updated_at,updated_at) VALUES ('acct','test',?,?,?,?,?,'cus','price','active',NULL,0,0)`)
    .run(subId, 'order-' + subId, user, app, planId);
  const paidLine = (user, subId, app, line, validUntil) => {
    sqlite.prepare(`INSERT INTO subscription_invoice_grants (stripe_account,stripe_mode,invoice_line_id,stripe_invoice_id,stripe_subscription_id,entitlement_id,
      period_start,period_end,amount_paid,currency,granted_at) VALUES ('acct','test',?,?,?,?,0,?,3800,'hkd',0)`).run(line, 'in-' + line, subId, 'subline_' + line, validUntil);
    sqlite.prepare(`INSERT INTO app_entitlements (entitlement_id,user_uuid,app_id,source,source_event_id,permanent,valid_until) VALUES (?,?,?,'stripe_subscription',?,0,?)`)
      .run('subline_' + line, user, app, line, validUntil);
  };
  const snapshot = async user => (await (await USER_QUOTA.get(user).fetch(new Request('https://quota.internal/snapshot', { method: 'POST', body: JSON.stringify({ now: NOW }) }))).json());
  const assignment = user => sqlite.prepare('SELECT * FROM ai_allowance_assignments WHERE user_uuid=?').get(user);
  return { sqlite, env, plan, subscribe, paidLine, snapshot, assignment, outage(value) { available = !value; } };
}

const NOW = 1_800_000_000;
const DAY = 86_400;

test('plan allowance validation: positive integers, 5-hour not above weekly, 0/0 means none', () => {
  assert.deepEqual(validAllowance({ session_units: 100, weekly_units: 1000 }), { session_units: 100, weekly_units: 1000 });
  assert.equal(validAllowance({ session_units: 0, weekly_units: 0 }), undefined);
  assert.equal(validAllowance(undefined), undefined);
  assert.equal(validAllowance({ session_units: 2000, weekly_units: 1000 }), null);
  assert.equal(validAllowance({ session_units: -1, weekly_units: 10 }), null);
  assert.equal(validAllowance({ session_units: 1.5, weekly_units: 10 }), null);
  assert.equal(validAllowance([100, 1000]), null);
});

test('first payment applies the allowance; duplicate events and renewals do not change the version', async () => {
  const f = fixture();
  f.plan('scribe-plus', 'scribe', { session_units: 500, weekly_units: 4000 });
  f.subscribe('u1', 'sub_1', 'scribe-plus', 'scribe');
  assert.equal((await f.snapshot('u1')).session.included, false, 'no allowance before the first paid period');
  f.paidLine('u1', 'sub_1', 'scribe', 'il_1', NOW + 30 * DAY);
  const first = await syncAiAllowance(f.env, 'u1', NOW);
  assert.deepEqual([first.state, first.version, first.changed], ['applied', 1, true]);
  let view = await f.snapshot('u1');
  assert.equal(view.session.included, true);
  assert.equal(view.weekly.included, true);
  assert.equal(view.session.remaining_percent, 100);
  assert.equal(view.session.resets_at, null, 'fixed window starts only with first use');
  // A replayed webhook recomputes the same target.
  assert.deepEqual(await syncAiAllowance(f.env, 'u1', NOW), { state: 'applied', version: 1, changed: false });
  // Renewal: a new paid line extends access, same allowance, same version, later expiry recorded.
  f.paidLine('u1', 'sub_1', 'scribe', 'il_2', NOW + 60 * DAY);
  assert.deepEqual(await syncAiAllowance(f.env, 'u1', NOW + 29 * DAY), { state: 'applied', version: 1, changed: false });
  assert.equal(f.assignment('u1').valid_until, NOW + 60 * DAY);
  view = await f.snapshot('u1');
  assert.equal(view.extra_credits.available, 0, 'Extra AI Credits are untouched');
});

test('expiry removes the allowance through the scheduled sweep; usage windows keep their fixed reset time', async () => {
  const f = fixture();
  f.plan('scribe-plus', 'scribe', { session_units: 500, weekly_units: 4000 });
  f.subscribe('u1', 'sub_1', 'scribe-plus', 'scribe');
  f.paidLine('u1', 'sub_1', 'scribe', 'il_1', NOW + DAY);
  await syncAiAllowance(f.env, 'u1', NOW);
  // Use some allowance so a window exists.
  const call = (route, body) => f.env.USER_QUOTA.get('u1').fetch(new Request('https://quota.internal/' + route, { method: 'POST', body: JSON.stringify({ now: NOW, ...body }) }));
  assert.equal((await call('admit', { id: 'op-1', units: 100 })).status, 200);
  assert.equal((await call('settle', { id: 'op-1', actual: 100 })).status, 200);
  const before = await f.snapshot('u1');
  assert.equal(before.session.remaining_percent, 80);
  const resetsAt = before.weekly.resets_at;
  const outcomes = await resumeAiAllowances(f.env, 25, NOW + 2 * DAY);
  assert.deepEqual(outcomes.map(o => [o.user_uuid, o.state, o.version]), [['u1', 'applied', 2]]);
  const after = f.assignment('u1');
  assert.deepEqual([after.session_units, after.weekly_units, after.source_plan_id], [0, 0, null]);
  const view = await f.snapshot('u1');
  assert.equal(view.session.included, false);
  assert.equal(view.weekly.resets_at, resetsAt, 'the weekly window keeps its original end');
});

test('a plan allowance change reaches subscribers; a lower version is never pushed', async () => {
  const f = fixture();
  f.plan('scribe-plus', 'scribe', { session_units: 500, weekly_units: 4000 });
  f.subscribe('u1', 'sub_1', 'scribe-plus', 'scribe');
  f.paidLine('u1', 'sub_1', 'scribe', 'il_1', NOW + 30 * DAY);
  await syncAiAllowance(f.env, 'u1', NOW);
  f.sqlite.prepare("UPDATE subscription_plans SET entitlement_json=? WHERE plan_id='scribe-plus'").run(JSON.stringify({ ai_allowance: { session_units: 800, weekly_units: 6000 } }));
  await markPlanForRecompute(f.env, 'scribe-plus');
  assert.equal(f.assignment('u1').state, 'pending');
  await resumeAiAllowances(f.env, 25, NOW + 10);
  const row = f.assignment('u1');
  assert.deepEqual([row.state, row.version, row.session_units, row.weekly_units], ['applied', 2, 800, 6000]);
  // The quota object refuses an older version, so a stale writer cannot roll the allowance back.
  const stale = await f.env.USER_QUOTA.get('u1').fetch(new Request('https://quota.internal/plan', { method: 'POST', body: JSON.stringify({ now: NOW, version: 1, session: 500, weekly: 4000 }) }));
  assert.equal(stale.status, 409);
});

test('two allowance-bearing subscriptions are not aggregated: conflict, last applied allowance kept', async () => {
  const f = fixture();
  f.plan('scribe-plus', 'scribe', { session_units: 500, weekly_units: 4000 });
  f.plan('studio-pro', 'studio', { session_units: 300, weekly_units: 2000 });
  f.subscribe('u1', 'sub_1', 'scribe-plus', 'scribe');
  f.paidLine('u1', 'sub_1', 'scribe', 'il_1', NOW + 30 * DAY);
  await syncAiAllowance(f.env, 'u1', NOW);
  f.subscribe('u1', 'sub_2', 'studio-pro', 'studio');
  f.paidLine('u1', 'sub_2', 'studio', 'il_9', NOW + 30 * DAY);
  const target = await computeTarget(f.env, 'u1', NOW);
  assert.equal(target.kind, 'conflict');
  assert.equal(target.plans.length, 2);
  assert.deepEqual(await syncAiAllowance(f.env, 'u1', NOW), { state: 'conflict' });
  const row = f.assignment('u1');
  assert.deepEqual([row.state, row.version, row.session_units, row.weekly_units], ['conflict', 1, 500, 4000]);
  assert.equal(JSON.parse(row.detail_json).reason, 'multiple_subscription_allowances');
  assert.equal((await f.snapshot('u1')).session.included, true, 'the person keeps the allowance they already had');
  // When one subscription ends the conflict resolves on the next sweep.
  f.sqlite.prepare("UPDATE app_entitlements SET valid_until=? WHERE entitlement_id='subline_il_9'").run(NOW + 5);
  await resumeAiAllowances(f.env, 25, NOW + 10);
  assert.deepEqual([f.assignment('u1').state, f.assignment('u1').session_units], ['applied', 500]);
});

test('a plan without an allowance and an unavailable quota object are handled without loss', async () => {
  const f = fixture();
  f.plan('studio-basic', 'studio', null);
  f.subscribe('u2', 'sub_3', 'studio-basic', 'studio');
  f.paidLine('u2', 'sub_3', 'studio', 'il_3', NOW + 30 * DAY);
  assert.deepEqual(await syncAiAllowance(f.env, 'u2', NOW), { state: 'none' });
  assert.equal(f.assignment('u2'), undefined, 'nothing recorded for plans without an allowance');
  f.plan('scribe-plus', 'scribe', { session_units: 500, weekly_units: 4000 });
  f.subscribe('u3', 'sub_4', 'scribe-plus', 'scribe');
  f.paidLine('u3', 'sub_4', 'scribe', 'il_4', NOW + 30 * DAY);
  f.outage(true);
  const failed = await syncAiAllowance(f.env, 'u3', NOW);
  assert.equal(failed.state, 'pending');
  assert.equal(f.assignment('u3').state, 'pending');
  f.outage(false);
  await resumeAiAllowances(f.env, 25, NOW + 60);
  assert.deepEqual([f.assignment('u3').state, f.assignment('u3').version], ['applied', 1]);
  assert.equal((await f.snapshot('u3')).session.included, true);
});
