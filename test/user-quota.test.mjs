import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { UserQuota } from '../src/quota/user-quota.mjs';

function quota() {
  const db = new DatabaseSync(':memory:');
  const storage = { sql: { exec(query, ...values) {
    const statement = db.prepare(query);
    return { toArray: () => statement.all(...values) };
  } }, transactionSync(work) {
    db.exec('BEGIN');
    try { const result = work(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  } };
  const object = new UserQuota({ storage });
  return { db, send: async (path, input) => {
    const response = await object.fetch(new Request('https://quota.internal/' + path,
      { method:'POST', body:JSON.stringify(input) }));
    return { status:response.status, json:await response.json() };
  } };
}

test('quota holds both windows, settles an old request in its original windows, and keeps extra credits separate', async () => {
  const q = quota();
  const base = 1800000000;
  try {
    await q.send('plan',{version:1, session:100, weekly:200, now:base});
    await q.send('credits',{id:'grant-1',units:50,expires_at:null,now:base});
    assert.equal((await q.send('admit',{id:'job-1', units:90, now:base})).status,200);
    assert.equal((await q.send('admit',{id:'job-2', units:20, now:base+1})).status,429);
    await q.send('opt-in',{enabled:true,now:base});
    assert.equal((await q.send('admit',{id:'job-2', units:20, now:base+1})).status,200);
    await q.send('settle',{id:'job-2',actual:20, now:base+2});
    const before = (await q.send('snapshot',{now:base+3})).json;
    assert.equal(before.session.remaining_percent,0);
    assert.equal(before.extra_credits.available,40);
    const next = base+18000;
    assert.equal((await q.send('admit',{id:'job-3',units:25,now:next})).status,200);
    assert.equal((await q.send('settle',{id:'job-1',actual:60,now:next+1})).status,200);
    const duplicate = await q.send('settle',{id:'job-1',actual:60,now:next+5});
    assert.equal(duplicate.status,200);
    assert.equal((await q.send('settle',{id:'job-1',actual:50,now:next+5})).status,409);
    const after = (await q.send('snapshot',{now:next+8})).json;
    assert.equal(after.session.remaining_percent,75);
    assert.equal(after.weekly.remaining_percent,52);
    assert.equal(after.extra_credits.available,40);
  } finally { q.db.close(); }
});

test('a failed first reservation does not start a window and an expired credit cannot fund new work', async () => {
  const q = quota();
  const base = 1800000000;
  try {
    await q.send('plan',{version:1,session:10,weekly:20,now:base});
    await q.send('credits',{id:'short',units:50,expires_at:base+5,now:base});
    await q.send('opt-in',{enabled:true,now:base});
    await q.send('admit',{id:'abandoned',units:10,now:base});
    await q.send('settle',{id:'abandoned',actual:0,now:base+1});
    assert.equal((await q.send('snapshot',{now:base+1})).json.session.resets_at,null);
    assert.equal((await q.send('admit',{id:'job-after-expiry',units:11,now:base+5})).status,429);
    assert.equal((await q.send('snapshot',{now:base+5})).json.extra_credits.available,0);
  } finally { q.db.close(); }
});
