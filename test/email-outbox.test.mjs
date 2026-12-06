import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { drainEmailOutbox } from '../src/email-outbox.mjs';

// All migrations on node:sqlite; AuthCenter is simulated. No email is sent.
function d1(sqlite) {
  const statement = (sql, args = []) => ({ sql, args, bind(...values) { return statement(sql, values); },
    async first() { return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { return { results: sqlite.prepare(sql).all(...args) }; },
    async run() { return { meta: sqlite.prepare(sql).run(...args) }; } });
  return { prepare: sql => statement(sql) };
}
function fixture(reply) {
  const sqlite = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(file, dir), 'utf8'));
  const calls = [];
  const env = { DB: d1(sqlite), AUTH_SERVER_ORIGIN: 'https://accounts.example.invalid', BILLING_AUTH_SERVICE_TOKEN: 'isolated-fixture-billing-service-token',
    PUBLIC_HOST: 'billing.example.invalid', AUTH_SERVICE: { async fetch(request) { calls.push(await request.json()); return reply(calls.length); } } };
  const notify = (id, user, category) => sqlite.prepare(`INSERT INTO billing_notifications (notification_id,user_uuid,category,title,body,source_event_id,important,created_at)
    VALUES (?,?,?,?,?,?,0,unixepoch())`).run(id, user, category, 'Storage almost full', 'You have used 90% of your storage.', 'event-' + id);
  const row = id => sqlite.prepare('SELECT * FROM billing_email_outbox WHERE notification_id = ?').get(id);
  return { sqlite, env, calls, notify, row };
}
const u1 = '11111111-1111-4111-8111-111111111111';
const u2 = '22222222-2222-4222-8222-222222222222';

test('only opted-in or mandatory notifications enter the outbox', async () => {
  const f = fixture(() => Response.json({ status: 'queued' }));
  f.sqlite.prepare('INSERT INTO billing_notification_preferences (user_uuid,email_usage,email_app_updates,updated_at) VALUES (?,1,0,unixepoch())').run(u1);
  f.notify('n-usage-1', u1, 'storage');
  f.notify('n-usage-2', u2, 'storage');
  f.notify('n-apps-1', u1, 'app_updates');
  f.notify('n-bill-1', u2, 'billing');
  assert.ok(f.row('n-usage-1'));
  assert.equal(f.row('n-usage-2'), undefined, 'no preference row means no optional email');
  assert.equal(f.row('n-apps-1'), undefined, 'app update emails are off for this user');
  assert.ok(f.row('n-bill-1'), 'billing notices are always delivered');
  assert.equal(await drainEmailOutbox(f.env), 2);
  assert.equal(f.row('n-usage-1').state, 'queued');
  assert.equal(f.calls[0].client_id, 'billing');
  assert.equal(f.calls[0].dedupe_key, 'notice:n-usage-1');
});

test('suppressed recipients are skipped; outages back off, then dead-letter', async () => {
  const f = fixture(n => n === 1 ? Response.json({ status: 'suppressed' }) : new Response(null, { status: 503 }));
  f.notify('n-bill-1', u1, 'billing');
  f.notify('n-bill-2', u2, 'billing');
  await drainEmailOutbox(f.env);
  assert.equal(f.row('n-bill-1').state, 'skipped');
  assert.equal(f.row('n-bill-1').last_error, 'suppressed');
  assert.equal(f.row('n-bill-2').state, 'pending');
  assert.ok(f.row('n-bill-2').next_attempt_at > Math.floor(Date.now() / 1000));
  for (let i = 0; i < 6; i++) {
    f.sqlite.prepare('UPDATE billing_email_outbox SET next_attempt_at = 0 WHERE notification_id = ?').run('n-bill-2');
    await drainEmailOutbox(f.env);
  }
  assert.equal(f.row('n-bill-2').state, 'dead');
});
