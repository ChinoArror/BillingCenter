import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index.mjs';

test('the public catalog only exposes current-generation prices for active products and Apps in its Stripe environment', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const name of ['0001_billing_core.sql', '0003_catalog.sql', '0007_catalog_presentation.sql']) {
      db.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    }
    // V2.4 0020 adds columns to tables this subset fixture owns; statements for tables outside the subset are skipped.
    for (const statement of readFileSync(new URL('../migrations/0020_subscriptions_pricing_ai_models.sql', import.meta.url), 'utf8').split(/;\s*\n/)) {
      try { db.exec(statement); } catch (error) { if (!/no such table/.test(String(error.message))) throw error; }
    }
    for (const statement of readFileSync(new URL('../migrations/0029_gift_library.sql', import.meta.url), 'utf8').split(/;\s*\n/)) {
      try { db.exec(statement); } catch (error) { if (!/no such table|already exists|UNIQUE/.test(String(error.message))) throw error; }
    }
    for (const statement of readFileSync(new URL('../migrations/0033_custom_products.sql', import.meta.url), 'utf8').split(/;\s*\n/)) {
      try { db.exec(statement); } catch (error) { if (!/no such table|already exists|UNIQUE/.test(String(error.message))) throw error; }
    }
    for (const statement of readFileSync(new URL('../migrations/0037_platform_plans.sql', import.meta.url), 'utf8').split(/;\s*\n/)) {
      try { if (statement.trim()) db.exec(statement); } catch (error) { if (!/no such table|duplicate column|already exists/.test(String(error.message))) throw error; }
    }
    db.exec(`
      INSERT INTO registered_apps VALUES ('app',1,'lifetime','active');
      INSERT INTO products (product_id,app_id,name,description,kind,generation,state,stripe_account,stripe_mode,stripe_product_id) VALUES ('p','app','A fixture','A description','lifetime_access',2,'live','acct_catalog','live','prod_fixture');
      INSERT INTO prices (price_code,version,product_id,product_generation,currency,unit_amount,billing_interval,stripe_account,stripe_mode,stripe_price_id,active) VALUES ('obsolete',1,'p',1,'hkd',120,NULL,'acct_catalog','live','price_obsolete',1);
      INSERT INTO prices (price_code,version,product_id,product_generation,currency,unit_amount,billing_interval,stripe_account,stripe_mode,stripe_price_id,active) VALUES ('sandbox',1,'p',2,'hkd',120,NULL,'acct_catalog','test','price_test',1);
      INSERT INTO prices (price_code,version,product_id,product_generation,currency,unit_amount,billing_interval,stripe_account,stripe_mode,stripe_price_id,active) VALUES ('other-account',1,'p',2,'hkd',120,NULL,'acct_other','live','price_other',1);
      INSERT INTO prices (price_code,version,product_id,product_generation,currency,unit_amount,billing_interval,stripe_account,stripe_mode,stripe_price_id,active) VALUES ('current',1,'p',2,'hkd',120,NULL,'acct_catalog','live','price_current',1);
      INSERT INTO prices (price_code,version,product_id,product_generation,currency,unit_amount,billing_interval,stripe_account,stripe_mode,stripe_price_id,active) VALUES ('foreign',1,'p',2,'usd',120,NULL,'acct_catalog','live','price_foreign',1);
    `);
    const env = {
      STRIPE_ACCOUNT_ID: 'acct_catalog', STRIPE_WEBHOOK_MODE: 'live',
      DB: { prepare: sql => ({ bind: (...args) => ({ all: () => ({ results: db.prepare(sql).all(...args) }) }) }) },
    };
    const catalog = () => worker.fetch(new Request('https://example.invalid/v1/catalog'), env);
    const response = await catalog();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { items: [{
      id: 'current', product_id: 'p', app_id: 'app', name: 'A fixture', description: 'A description',
      kind: 'lifetime_access', access_model: 'lifetime', unit_amount: 120, currency: 'hkd',
      billing_interval: null, price_code: 'current',
    }], topup: null });
    db.exec("UPDATE products SET state = 'retirement_unknown'");
    assert.deepEqual(await (await catalog()).json(), { items: [], topup: null });
    db.exec("UPDATE products SET state = 'live'; UPDATE registered_apps SET status = 'paused'");
    assert.deepEqual(await (await catalog()).json(), { items: [], topup: null });
  } finally {
    db.close();
  }
});
