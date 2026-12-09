import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { startCheckout, settleCheckoutEvent,reconcileCheckoutOrders } from '../src/stripe/checkout.mjs';
import { settleRefundEvent } from '../src/stripe/refunds.mjs';
import { settleDisputeEvent } from '../src/stripe/disputes.mjs';
import { requestRefund,drainRefundCommands } from '../src/stripe/refund-commands.mjs';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const file of ['0001_billing_core.sql', '0002_stripe_events.sql', '0003_catalog.sql', '0005_checkout.sql', '0013_stripe_refund_ledger.sql', '0016_stripe_disputes.sql', '0017_admin_refund_requests.sql', '0028_receipts.sql']) {
    sqlite.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  }
  // Gift tables (refunds revoke gifts an order triggered); statements for tables outside the subset are skipped.
  for (const file of ['0018_operations_gifts_meters.sql', '0029_gift_library.sql', '0030_gift_revocation.sql', '0032_gift_rules.sql', '0033_custom_products.sql', '0034_account_criteria.sql']) {
    for (const statement of readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8').split(/;\s*\n/)) {
      try { if (statement.trim()) sqlite.exec(statement); } catch (error) { if (!/no such table|already exists/.test(String(error.message))) throw error; }
    }
  }
  // V2.4 0020 adds columns to tables this subset fixture owns; statements for tables outside the subset are skipped.
  for (const statement of readFileSync(new URL('../migrations/0020_subscriptions_pricing_ai_models.sql', import.meta.url), 'utf8').split(/;\s*\n/)) {
    try { sqlite.exec(statement); } catch (error) { if (!/no such table/.test(String(error.message))) throw error; }
  }
  sqlite.exec(`INSERT OR IGNORE INTO registered_apps VALUES ('demo',1,'lifetime','active');
    INSERT INTO products (product_id,app_id,name,description,kind,generation,state,stripe_account,stripe_mode,stripe_product_id) VALUES ('product','demo','Private fixture',NULL,'lifetime_access',1,'live','acct_fixture','test','prod_fixture');
    INSERT INTO prices (price_code,version,product_id,product_generation,currency,unit_amount,billing_interval,stripe_account,stripe_mode,stripe_price_id,active) VALUES ('buy',1,'product',1,'hkd',950,NULL,'acct_fixture','test','price_fixture',1);
    INSERT INTO prices (price_code,version,product_id,product_generation,currency,unit_amount,billing_interval,stripe_account,stripe_mode,stripe_price_id,active) VALUES ('wrong-currency',1,'product',1,'usd',950,NULL,'acct_fixture','test','price_usd',1);`);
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
        client_reference_id:order.order_id, status:'open', payment_status:'unpaid', currency:'hkd', amount_total:950,
        payment_intent:'pi_fixture',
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
  return { sqlite, env, stripe, start, settle, attempts:()=>attempts, session:()=>session, hook:value=>{creationHook=value;} };
}

test('Checkout reuses a persistent intent and only one paid Stripe session grants permanent access', async () => {
  const f = fixture();
  try {
    assert.equal((await f.start('invalid-currency-op','wrong-currency')).status,409);
    assert.equal(f.attempts(),0);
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

test('a disputed paid order is linked by Charge and PaymentIntent and stale snapshots cannot reopen it', async () => {
  const f=fixture();
  try {
    const {order_id}=await (await f.start()).json();
    f.session().status='complete';f.session().payment_status='paid';
    await f.settle();
    const charge={id:'ch_disputed',object:'charge',livemode:false,customer:'cus_fixture',paid:true,currency:'hkd',
      amount_captured:950,payment_intent:'pi_fixture',metadata:{aryuki_service:'billing',aryuki_order_id:order_id}};
    const dispute={id:'du_example',object:'dispute',livemode:false,charge:charge.id,payment_intent:'pi_fixture',currency:'hkd',
      amount:950,status:'needs_response',reason:'general',evidence_details:{due_by:999}};
    f.stripe.getCharge=async()=>charge;
    f.stripe.getDispute=async()=>dispute;
    const settle=provider_created_at=>settleDisputeEvent(f.env,f.stripe,{stripe_object_id:dispute.id,provider_created_at});
    await settle(100);
    assert.equal(f.sqlite.prepare('SELECT status FROM stripe_disputes').get().status,'needs_response');
    dispute.status='won';
    await settle(200);
    dispute.status='under_review';
    await settle(150);
    assert.equal(f.sqlite.prepare('SELECT status FROM stripe_disputes').get().status,'won');
    assert.equal(f.sqlite.prepare('SELECT revoked_at FROM app_entitlements').get().revoked_at,null);
    dispute.payment_intent='pi_unrelated';
    await assert.rejects(settle(300),/Invalid dispute association/);
  } finally {f.sqlite.close();}
});

test('an unknown refund is reconciled using provider metadata without redispatching across days', async () => {
  const f=fixture();
  try {
    const {order_id}=await (await f.start()).json();
    f.session().status='complete';f.session().payment_status='paid';
    await f.settle();
    const op={operation_id:crypto.randomUUID(),order_id,amount:400,reason:'Verified duplicate payment',confirm:true};
    let calls=0;
    let refund;
    f.stripe.createRefund=async(intent,amount,operation)=>{
      calls++;
      refund={id:'re_recovered',object:'refund',charge:'ch_paid',payment_intent:intent,amount,currency:'hkd',
        status:'succeeded',created:Math.floor(Date.now()/1000),metadata:{aryuki_refund_operation:operation}};
      throw new Error('Network response lost');
    };
    f.stripe.getRefund=async()=>refund;
    f.stripe.getCharge=async()=>({id:'ch_paid',object:'charge',livemode:false,customer:'cus_fixture',paid:true,currency:'hkd',
      amount_captured:950,payment_intent:'pi_fixture',metadata:{aryuki_service:'billing',aryuki_order_id:order_id}});
    f.stripe.findRefund=async(intent,operation)=>intent===refund.payment_intent && operation===op.operation_id ? refund : null;
    const send=(body=op)=>requestRefund(f.env,f.stripe,'admin',body);
    assert.deepEqual((await Promise.all([send(),send()])).map(r=>r.status),[202,202]);
    assert.equal((await send({...op,amount:350})).status,409);
    assert.equal((await send({...op,operation_id:crypto.randomUUID()})).status,409);
    f.sqlite.exec('UPDATE admin_refund_requests SET created_at=unixepoch()-90000,retry_at=0');
    assert.equal((await send()).status,202);
    await drainRefundCommands(f.env,f.stripe);
    assert.equal((await send()).status,200);
    assert.equal(calls,1);
    assert.equal(f.sqlite.prepare('SELECT sum(amount) AS amount FROM stripe_refunds').get().amount,400);
    assert.equal((await send({...op,operation_id:crypto.randomUUID(),amount:551})).status,409);
    assert.equal(f.sqlite.prepare('SELECT revoked_at FROM app_entitlements').get().revoked_at,null);
  } finally {f.sqlite.close();}
});

test('refunds preserve a partial grant, deduplicate provider updates, and revoke only the fully refunded order', async () => {
  const f = fixture();
  try {
    const { order_id } = await (await f.start()).json();
    const charge = {
      object:'charge', id:'ch_fixture', livemode:false, paid:true, customer:'cus_fixture', amount_captured:950,
      currency:'hkd', payment_intent:'pi_fixture',
      metadata:{aryuki_service:'billing',aryuki_order_id:order_id},
    };
    const refund = { object:'refund', id:'re_partial', charge:charge.id, payment_intent:charge.payment_intent,
      currency:'hkd', amount:300, status:'pending', reason:'requested_by_customer' };
    f.stripe.getCharge = async () => charge;
    f.stripe.getRefund = async () => refund;
    const sync = time => settleRefundEvent(f.env,f.stripe,{stripe_object_id:refund.id,provider_created_at:time});
    await assert.rejects(sync(100), /Waiting for Checkout/);
    f.session().status='complete'; f.session().payment_status='paid';
    await f.settle();
    f.sqlite.exec(`INSERT INTO app_entitlements(entitlement_id,user_uuid,app_id,source,source_event_id,permanent)
      VALUES ('grandfathered','user-a','demo','verified_import','legacy-order',1);`);
    await sync(100);
    refund.status='succeeded';
    await sync(110);
    await sync(110);
    refund.status='pending';
    await sync(100);
    assert.equal(f.sqlite.prepare("SELECT status FROM stripe_refunds WHERE refund_id='re_partial'").get().status,'succeeded');
    assert.equal(f.sqlite.prepare("SELECT revoked_at FROM app_entitlements WHERE entitlement_id=?").get(order_id).revoked_at,null);
    refund.id='re_remaining'; refund.amount=650; refund.status='failed';
    await sync(120);
    assert.equal(f.sqlite.prepare("SELECT revoked_at FROM app_entitlements WHERE entitlement_id=?").get(order_id).revoked_at,null);
    refund.id='re_full'; refund.status='succeeded'; refund.currency='usd';
    await assert.rejects(sync(130), /does not match/);
    refund.currency='hkd';
    await sync(130);
    await f.settle();
    assert.ok(f.sqlite.prepare("SELECT revoked_at FROM app_entitlements WHERE entitlement_id=?").get(order_id).revoked_at);
    assert.equal(f.sqlite.prepare("SELECT revoked_at FROM app_entitlements WHERE entitlement_id='grandfathered'").get().revoked_at,null);
    assert.equal(f.sqlite.prepare("SELECT SUM(amount) AS n FROM stripe_refunds WHERE status='succeeded'").get().n,950);
    refund.id='re_excess'; refund.amount=100;
    await assert.rejects(sync(140), /Refund total exceeds original order/);
    assert.equal(f.sqlite.prepare("SELECT SUM(amount) AS n FROM stripe_refunds WHERE status='succeeded'").get().n,950);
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
    f.stripe.findCheckoutSession=async()=>f.session();
    f.sqlite.exec('UPDATE orders SET updated_at=0');
    await reconcileCheckoutOrders(f.env,f.stripe);
    assert.equal((await f.start()).status,200);
    assert.equal(f.attempts(),1);
    f.session().payment_status='paid'; f.session().status='complete';
    f.sqlite.exec('UPDATE orders SET updated_at=0');
    await reconcileCheckoutOrders(f.env,f.stripe);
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

test('a custom product sells a saved gift: the paid order gives the gift (no App purchase), records its version, and a full refund withdraws it', async () => {
  const f = fixture();
  const { revokeOrderGifts } = await import('../src/gift-rules.mjs');
  f.sqlite.exec(`INSERT INTO gift_templates (template_id,name,current_version,created_by) VALUES ('gt_00000000000000000000000000000001','Pack',2,'admin');
    INSERT INTO gift_template_versions (template_id,version,components_json,created_by) VALUES ('gt_00000000000000000000000000000001',2,'[{"kind":"lifetime_apps","app_ids":["demo"]}]','admin');
    INSERT INTO products (product_id,app_id,name,kind,generation,state,stripe_account,stripe_mode,stripe_product_id,sale_enabled) VALUES ('bundle_pack','billing','Demo pack','gift_bundle',1,'live','acct_fixture','test','prod_pack',1);
    INSERT INTO prices (price_code,version,product_id,product_generation,currency,unit_amount,billing_interval,stripe_account,stripe_mode,stripe_price_id,active) VALUES ('pack-buy',1,'bundle_pack',1,'hkd',950,NULL,'acct_fixture','test','price_pack',1);
    INSERT INTO custom_products (product_id,gift_template_id,created_by) VALUES ('bundle_pack','gt_00000000000000000000000000000001','admin');`);
  const started = await f.start('pack-operation-1', 'pack-buy');
  assert.equal(started.status, 200);
  const order = f.sqlite.prepare("SELECT order_id, app_id, order_kind, gift_template_id, gift_template_version FROM orders WHERE price_code='pack-buy'").get();
  assert.deepEqual([order.app_id, order.order_kind, order.gift_template_version], ['billing', 'lifetime', 2]);
  f.session().status = 'complete'; f.session().payment_status = 'paid'; f.session().line_items.data[0].price.id = 'price_pack';
  await f.settle();
  const paid = f.sqlite.prepare('SELECT payment_status, fulfillment_status FROM orders WHERE order_id=?').get(order.order_id);
  assert.deepEqual([paid.payment_status, paid.fulfillment_status], ['paid', 'fulfilled']);
  const access = f.sqlite.prepare("SELECT app_id, source FROM app_entitlements WHERE user_uuid='user-a' AND revoked_at IS NULL").all();
  assert.deepEqual(access.map(row => [row.app_id, row.source]), [['demo', 'gift_product']], 'the pack gives its gift, not a purchase of an App');
  const gift = f.sqlite.prepare("SELECT gift_id, origin_ref, template_version FROM admin_gifts WHERE source='gift_product'").get();
  assert.deepEqual([gift.origin_ref, gift.template_version], ['order:' + order.order_id, 2]);
  assert.equal(f.sqlite.prepare("SELECT kind FROM gift_trigger_events WHERE event_key=?").get('order:' + order.order_id).kind, 'product_purchase');
  // Settling again changes nothing; a full refund withdraws the gift.
  await f.settle();
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM admin_gifts WHERE source='gift_product'").get().n, 1);
  assert.equal(await revokeOrderGifts(f.env, order.order_id), 1);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM app_entitlements WHERE user_uuid='user-a' AND revoked_at IS NULL").get().n, 0);
});
