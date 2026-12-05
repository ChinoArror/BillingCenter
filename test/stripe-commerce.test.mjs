import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { startCheckout, settleCheckoutEvent } from '../src/stripe/checkout.mjs';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const file of ['0001_billing_core.sql', '0002_stripe_events.sql', '0003_catalog.sql', '0005_checkout.sql']) {
    sqlite.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  }
  sqlite.exec(`INSERT INTO registered_apps VALUES ('demo',1,'lifetime','active');
    INSERT INTO products VALUES ('product','demo','Private fixture',NULL,'lifetime_access',1,'live','acct_fixture','test','prod_fixture');
    INSERT INTO prices VALUES ('buy',1,'product',1,'usd',950,NULL,'acct_fixture','test','price_fixture',1);`);
  const db = { prepare(sql) {
    let values = [];
    const statement = { bind(...args) { values = args; return statement; },
      async first() { return sqlite.prepare(sql).get(...values) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...values) }; },
      execute() { return { meta: sqlite.prepare(sql).run(...values) }; },
      async run() { return statement.execute(); } };
    return statement;
  }, async batch(statements) {
    sqlite.exec('BEGIN');
    try { const results = statements.map(s=>s.execute()); sqlite.exec('COMMIT'); return results; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } };
  const env = { DB:db, STRIPE_ACCOUNT_ID:'acct_fixture', STRIPE_WEBHOOK_MODE:'test', STRIPE_CHECKOUT_ENABLED:'true' };
  let attempts = 0;
  let session;
  let creationHook;
  const stripe = {
    async createCustomer(id) { return { object:'customer', id:'cus_fixture', livemode:false, metadata:{aryuki_customer_id:id} }; },
    async createSession(order) {
      attempts++;
      session = { id:'cs_fixture', object:'checkout.session', mode:'payment', livemode:false, customer:'cus_fixture',
        client_reference_id:order.order_id, status:'open', payment_status:'unpaid', currency:'usd', amount_total:950,
        url:'https://checkout.stripe.com/c/pay/cs_fixture', metadata:{aryuki_service:'billing',aryuki_order_id:order.order_id},
        line_items:{has_more:false,data:[{price:{id:'price_fixture'},quantity:1}]} };
      await creationHook?.();
      return session;
    },
    async getSession() { return session; },
    async expireSession() { session.status = 'expired'; return session; },
  };
  const start = (operation = 'fixture-operation-1', price = 'buy') => startCheckout(env, stripe, 'user-a',
    { operation_id:operation, price_code:price, quantity:1 }, 'https://billing.example.invalid');
  const settle = () => settleCheckoutEvent(env, stripe, { stripe_object_id:'cs_fixture' });
  return { sqlite, start, settle, attempts:()=>attempts, session:()=>session, hook:value=>{creationHook=value;} };
}

test('Checkout reuses a persistent intent and only one paid Stripe session grants permanent access', async () => {
  const f = fixture();
  try {
    const started = await f.start();
    assert.equal(started.status,200);
    assert.deepEqual(await (await f.start()).json(),await started.json());
    assert.equal((await f.start('fixture-operation-1','another-price')).status,409);
    assert.equal((await f.start('different-operation')).status,409);
    assert.equal(f.attempts(),1);
    await f.settle();
    assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM app_entitlements').get().n,0);
    f.session().status='complete'; f.session().payment_status='paid';
    await f.settle(); await f.settle();
    assert.deepEqual({...f.sqlite.prepare('SELECT user_uuid, permanent, source FROM app_entitlements').get()},
      {user_uuid:'user-a',permanent:1,source:'stripe_lifetime'});
  } finally { f.sqlite.close(); }
});

test('a lost Stripe response does not create another session the next day, and retired offers never expose a late Checkout URL', async () => {
  const f = fixture();
  try {
    f.hook(()=>{throw Error('fixture connection broke after request');});
    assert.equal((await f.start()).status,503);
    f.sqlite.exec('UPDATE orders SET created_at = created_at - 86401');
    assert.equal((await f.start()).status,503);
    assert.equal(f.attempts(),1);
    f.session().payment_status='paid'; f.session().status='complete';
    await f.settle();
    assert.equal(f.sqlite.prepare('SELECT fulfillment_status FROM orders').get().fulfillment_status,'fulfilled');
  } finally { f.sqlite.close(); }
  const retiring = fixture();
  try {
    retiring.hook(()=>retiring.sqlite.exec("UPDATE products SET state='pending_retirement'"));
    assert.equal((await retiring.start()).status,409);
    assert.equal(retiring.session().status,'expired');
    assert.equal((await retiring.start('other-operation-2')).status,409);
  } finally { retiring.sqlite.close(); }
});
