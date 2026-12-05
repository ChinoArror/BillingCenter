import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { reserveSignupGift, resolveSignupGift } from '../src/signup-gifts.mjs';

test('the last gift is reserved atomically, reconciled and dispatched once', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(readFileSync(new URL('../migrations/0001_billing_core.sql', import.meta.url), 'utf8'));
    sqlite.exec('ALTER TABLE signup_gift_claims ADD COLUMN code_hash TEXT'); // migration 0019
    sqlite.exec("INSERT INTO signup_gift_campaigns VALUES ('demo', 1, 1, 1, '[]')");
    const db = {
      prepare(sql) {
        const statement = sqlite.prepare(sql);
        return { bind(...values) { return {
          run: async () => statement.run(...values),
          first: async () => statement.get(...values) ?? null
        }; } };
      },
      async batch(statements) {
        sqlite.exec('BEGIN');
        try {
          for (const statement of statements) await statement.run();
          sqlite.exec('COMMIT');
        } catch (error) {
          sqlite.exec('ROLLBACK');
          throw error;
        }
      }
    };
    const outcomes = await Promise.all(['signup-a','signup-b'].map(id => reserveSignupGift(db,'demo',id,1)));
    const winner = outcomes.find(Boolean);
    assert.equal(outcomes.filter(Boolean).length, 1);
    assert.equal((await resolveSignupGift(db,'demo',winner.signup_id,{type:'unknown'},2)).claim.state,'reconcile_required');
    assert.equal(await reserveSignupGift(db,'demo','signup-c',3), null);
    sqlite.exec("UPDATE signup_gift_campaigns SET version = 2, benefits_json = '[1]'");
    const fact = {type:'committed',userUuid:'user-a'};
    assert.equal((await resolveSignupGift(db,'demo',winner.signup_id,fact,4)).claim.state, 'committed');
    assert.equal((await resolveSignupGift(db,'demo',winner.signup_id,fact,5)).conflict, false);
    assert.equal((await resolveSignupGift(db,'demo',winner.signup_id,{type:'aborted'},6)).conflict, true);
    const outbox = sqlite.prepare('SELECT campaign_version, benefits_json FROM signup_gift_outbox').all();
    assert.deepEqual(outbox.map(row => [row.campaign_version,row.benefits_json]), [[1,'[]']]);
  } finally {
    sqlite.close();
  }
});
