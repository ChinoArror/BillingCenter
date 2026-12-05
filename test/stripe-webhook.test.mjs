import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index.mjs';

const secret = 'fixture-webhook-signing-secret';
const account = 'acct_fixture';
const event = {
  id: 'evt_fixture', object: 'event', type: 'checkout.session.completed',
  created: 1_800_000_000, livemode: false, api_version: 'fixture',
  data: { object: {
    id: 'cs_fixture', object: 'checkout.session', email: 'synthetic@example.invalid',
    metadata: { aryuki_service: 'billing', aryuki_order_id: 'order_fixture_abc123' },
  } },
};
const body = JSON.stringify(event, null, 2);
const post = (raw, { timestamp = Math.floor(Date.now() / 1000), signedBody = raw } = {}) => {
  const signature = createHmac('sha256', secret).update(timestamp + '.' + signedBody).digest('hex');
  return new Request('https://billing.example.invalid/v1/webhooks/stripe', {
    method: 'POST', body: raw,
    headers: { 'content-type': 'application/json', 'stripe-signature': 't=' + timestamp + ',v1=' + signature },
  });
};

function database() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../migrations/0002_stripe_events.sql', import.meta.url), 'utf8'));
  const env = {
    STRIPE_WEBHOOK_SECRET: secret, STRIPE_WEBHOOK_MODE: 'test', STRIPE_ACCOUNT_ID: account,
    DB: { prepare(sql) { return { bind(...values) { return { async run() { return sqlite.prepare(sql).run(...values); } }; } }; } },
  };
  return { sqlite, env };
}

test('the Stripe receiver is unavailable before configuration', async () => {
  assert.equal((await worker.fetch(post(body), {})).status, 503);
});

test('a signed snapshot is queued once without storing customer payload data', async () => {
  const { sqlite, env } = database();
  try {
    for (const attempt of [body, body]) {
      const result = await worker.fetch(post(attempt), env);
      assert.equal(result.status, 200);
      assert.equal(result.headers.get('cache-control'), 'no-store');
    }
    const rows = sqlite.prepare('SELECT * FROM stripe_events').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].account, account);
    assert.equal(rows[0].mode, 'test');
    assert.equal(rows[0].event_id, event.id);
    assert.equal(rows[0].stripe_object_id, 'cs_fixture');
    assert.equal(rows[0].status, 'pending');
    assert.doesNotMatch(JSON.stringify(rows[0]), /synthetic@example/);
  } finally {
    sqlite.close();
  }
});

test('invalid signatures, replay timestamps, account and live mode do not enter the inbox', async () => {
  const { sqlite, env } = database();
  try {
    for (const request of [
      post(body + ' ', {signedBody: body}),
      post(body, {timestamp: Math.floor(Date.now() / 1000) - 3600}),
      post(JSON.stringify({...event, livemode:true})),
      post(JSON.stringify({...event, account:'acct_other'})),
      post(JSON.stringify({...event, id:'arbitrary-event'})),
    ]) {
      assert.equal((await worker.fetch(request, env)).status, 400);
    }
    const oversized = ' '.repeat(1_100_000);
    assert.equal((await worker.fetch(post(oversized), env)).status, 413);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM stripe_events').get().count, 0);
  } finally {
    sqlite.close();
  }
});

test('a persistence failure returns a retryable HTTP error', async () => {
  const env = {
    STRIPE_WEBHOOK_SECRET: secret, STRIPE_WEBHOOK_MODE: 'test', STRIPE_ACCOUNT_ID: account,
    DB: { prepare() { throw new Error('synthetic database failure'); } },
  };
  assert.equal((await worker.fetch(post(body), env)).status, 503);
});

test('a signed checkout for another service is acknowledged without storing an event', async () => {
  const { sqlite, env } = database();
  try {
    const other = { ...event, data: { object: { ...event.data.object, metadata: { shop: 'unrelated' } } } };
    const response = await worker.fetch(post(JSON.stringify(other)), env);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { received: true, ignored: true });
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM stripe_events').get().count, 0);
  } finally {
    sqlite.close();
  }
});

test('a Stripe Dashboard refund can enter the signed inbox without service metadata', async () => {
  const {sqlite,env} = database();
  try {
    const refund = {...event,id:'evt_refund_fixture',type:'refund.updated',
      data:{object:{id:'re_fixture',object:'refund',reason:'requested_by_customer'}}};
    assert.deepEqual(await (await worker.fetch(post(JSON.stringify(refund)),env)).json(),{received:true});
    assert.equal(sqlite.prepare('SELECT stripe_object_id FROM stripe_events').get().stripe_object_id,'re_fixture');
  } finally { sqlite.close(); }
});
