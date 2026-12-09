import { availableResetCards, extendGiftTables, resetMeterOperation, resetMeterOperations, resetMeterTables } from './resets-meters.mjs';
import { executeMeter, extendStorageTables, meteringOperations, storageOperation, storageOperations, storageTables, storageUsage } from './storage.mjs';

const ttl = { session: 18_000, weekly: 604_800 };
const operations = new Set(['snapshot', 'plan', 'credits', 'credits-revoke', 'opt-in', 'admit', 'settle', 'outbox', 'ack', ...storageOperations, ...meteringOperations, ...resetMeterOperations]);
const validId = /^[A-Za-z0-9_.:-]{1,160}$/;
const units = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000_000;
const result = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const reject = (code, status = 400) => result({ code }, status);

export class UserQuota {
  constructor(state) {
    this.storage = state.storage;
    const ddl = [
      `CREATE TABLE IF NOT EXISTS plan (singleton INTEGER PRIMARY KEY CHECK (singleton=1), version INTEGER NOT NULL,
        session INTEGER NOT NULL, weekly INTEGER NOT NULL, allow_extra INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS windows (id TEXT PRIMARY KEY, kind TEXT NOT NULL, started_at INTEGER NOT NULL,
        ends_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, reserved INTEGER NOT NULL DEFAULT 0)`,
      'CREATE INDEX IF NOT EXISTS windows_live ON windows(kind, ends_at DESC)',
      `CREATE TABLE IF NOT EXISTS credit_lots (id TEXT PRIMARY KEY, granted INTEGER NOT NULL, available INTEGER NOT NULL,
        reserved INTEGER NOT NULL DEFAULT 0, expires_at INTEGER, created_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, limit_units INTEGER NOT NULL, plan_units INTEGER NOT NULL,
        session_id TEXT, weekly_id TEXT, actual INTEGER, created_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS credit_allocations (request_id TEXT NOT NULL, lot_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
        units INTEGER NOT NULL, PRIMARY KEY(request_id,lot_id))`,
      `CREATE TABLE IF NOT EXISTS quota_outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL,
        kind TEXT NOT NULL, payload TEXT NOT NULL, occurred_at INTEGER NOT NULL)`,
      'CREATE TABLE IF NOT EXISTS quota_event_ids (event_id TEXT PRIMARY KEY)',
      'INSERT OR IGNORE INTO plan (singleton,version,session,weekly) VALUES (1,0,0,0)',
      ...storageTables,
      ...resetMeterTables,
    ];
    this.storage.transactionSync(() => {
      for (const statement of ddl) this.run(statement);
      extendStorageTables(this);
      extendGiftTables(this);
    });
  }

  all(sql, ...params) { return this.storage.sql.exec(sql, ...params).toArray(); }
  first(sql, ...params) { return this.all(sql, ...params)[0] ?? null; }
  run(sql, ...params) { this.all(sql, ...params); }

  getPlan() { return this.first('SELECT * FROM plan WHERE singleton=1'); }

  window(kind, now) {
    return this.first('SELECT * FROM windows WHERE kind = ? AND ends_at > ? ORDER BY ends_at DESC, id LIMIT 1', kind, now);
  }

  lots(now) {
    return this.all(`SELECT * FROM credit_lots WHERE available > 0 AND (expires_at IS NULL OR expires_at > ?)
      ORDER BY expires_at IS NULL, expires_at, created_at, id`, now);
  }

  emit(id, kind, payload, now) {
    const inserted = this.first('INSERT INTO quota_event_ids VALUES (?) ON CONFLICT(event_id) DO NOTHING RETURNING event_id', id);
    if (inserted) this.run('INSERT INTO quota_outbox (event_id,kind,payload,occurred_at) VALUES (?,?,?,?)', id, kind, JSON.stringify(payload), now);
  }

  snapshot(now, storageLimit) {
    const plan = this.getPlan();
    const windowView = kind => {
      const row = this.window(kind, now);
      const limit = plan[kind];
      const spent = (row?.used ?? 0) + (row?.reserved ?? 0);
      const remaining = Math.max(0, limit - spent);
      const percentage = !limit ? 0 : remaining === limit ? 100 : !remaining ? 0 : Math.max(1, Math.min(99, Math.floor(remaining / limit * 100)));
      return { remaining_percent: percentage, resets_at: row?.used > 0 ? new Date(row.ends_at * 1000).toISOString() : null, included: Boolean(limit) };
    };
    const available = this.lots(now).reduce((sum, lot) => sum + BigInt(lot.available), 0n);
    return result({ session: windowView('session'), weekly: windowView('weekly'),
      extra_credits: { available: available <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(available) : String(available) },
      allow_extra_usage: Boolean(plan.allow_extra),
      reset_cards: { available: availableResetCards(this, now) },
      ...(Number.isSafeInteger(storageLimit) && storageLimit >= 0 ? {storage:storageUsage(this,storageLimit,now)} : {}) });
  }

  setPlan(body, now) {
    const { version, session, weekly } = body;
    if (!units(version) || version < 1 || !units(session) || !units(weekly)) return reject('invalid_plan');
    const old = this.getPlan();
    if (old.version === version) return old.session === session && old.weekly === weekly
      ? result({ state: 'applied' }) : reject('plan_conflict', 409);
    if (old.version > version) return reject('plan_outdated', 409);
    this.run('UPDATE plan SET version=?,session=?,weekly=? WHERE singleton=1', version, session, weekly);
    this.emit('plan:' + version, 'plan_applied', { version }, now);
    return result({ state: 'applied' });
  }

  addCredits(body, now) {
    const { id, units: quantity, expires_at: expiry } = body;
    if (typeof id !== 'string' || !validId.test(id) || !units(quantity) || !quantity
        || !(expiry === null || Number.isSafeInteger(expiry) && expiry > now)) return reject('invalid_credit_grant');
    const old = this.first('SELECT granted, expires_at FROM credit_lots WHERE id=?', id);
    if (old) return old.granted === quantity && old.expires_at === expiry
      ? result({ state: 'applied' }) : reject('grant_conflict', 409);
    this.run('INSERT INTO credit_lots (id,granted,available,expires_at,created_at) VALUES (?,?,?,?,?)', id, quantity, quantity, expiry, now);
    this.emit('credit:' + id, 'credits_granted', { lot_id: id, units: quantity, expires_at: expiry }, now);
    return result({ state: 'applied' });
  }

  // Gift revocation: forfeits what is left of a credit lot. Credits already used stay used; credits held by a request in
  // progress are forfeited when it settles. preview: true reports without changing anything.
  revokeCredits(body, now) {
    if (typeof body.id !== 'string' || !validId.test(body.id)) return reject('invalid_credit_revoke');
    const lot = this.first('SELECT * FROM credit_lots WHERE id=?', body.id);
    if (!lot) return result({ state: 'not_found', reclaimed: 0 });
    const live = lot.expires_at === null || lot.expires_at > now;
    const used = lot.granted - lot.available - lot.reserved;
    if (lot.revoked_at !== null) return result({ state: 'revoked', duplicate: true, granted: lot.granted, used });
    const view = { granted: lot.granted, used, in_use: lot.reserved, reclaimed: live ? lot.available : 0, expired: !live };
    if (body.preview === true) return result({ state: 'preview', ...view });
    this.run('UPDATE credit_lots SET available = 0, revoked_at = ? WHERE id = ? AND revoked_at IS NULL', now, lot.id);
    this.emit('credit-revoke:' + lot.id, 'credits_revoked', { lot_id: lot.id, reclaimed: view.reclaimed, in_use: lot.reserved }, now);
    return result({ state: 'revoked', duplicate: false, ...view });
  }

  admit(body, now) {
    const { id, units: quantity } = body;
    if (typeof id !== 'string' || !validId.test(id) || !units(quantity) || !quantity) return reject('invalid_reservation');
    const old = this.first('SELECT limit_units, actual FROM requests WHERE id=?', id);
    if (old) return old.limit_units === quantity
      ? result({ state: old.actual === null ? 'reserved' : 'settled', duplicate: true }) : reject('operation_conflict', 409);
    const plan = this.getPlan();
    const active = { session: this.window('session', now), weekly: this.window('weekly', now) };
    const remaining = kind => Math.max(0, plan[kind] - (active[kind]?.used ?? 0) - (active[kind]?.reserved ?? 0));
    const planUnits = Math.min(quantity, remaining('session'), remaining('weekly'));
    const extra = quantity - planUnits;
    if (extra && !plan.allow_extra) return reject('quota_exhausted', 429);
    const lots = extra ? this.lots(now) : [];
    if (lots.reduce((sum, lot) => Math.min(extra, sum + lot.available), 0) < extra) return reject('quota_exhausted', 429);
    const ids = { session: null, weekly: null };
    if (planUnits) {
      for (const kind of Object.keys(ttl)) {
        const windowId = active[kind]?.id ?? crypto.randomUUID();
        this.run('INSERT OR IGNORE INTO windows (id,kind,started_at,ends_at) VALUES (?,?,?,?)', windowId, kind, now, now + ttl[kind]);
        this.run('UPDATE windows SET reserved = reserved + ? WHERE id = ?', planUnits, windowId);
        ids[kind] = windowId;
      }
    }
    this.run('INSERT INTO requests (id,limit_units,plan_units,session_id,weekly_id,created_at) VALUES (?,?,?,?,?,?)',
      id, quantity, planUnits, ids.session, ids.weekly, now);
    let pending = extra;
    for (const [ordinal, lot] of lots.entries()) {
      if (!pending) break;
      const take = Math.min(pending, lot.available);
      this.run('UPDATE credit_lots SET available = available - ?, reserved = reserved + ? WHERE id = ?', take, take, lot.id);
      this.run('INSERT INTO credit_allocations VALUES (?,?,?,?)', id, lot.id, ordinal, take);
      pending -= take;
    }
    return result({ state: 'reserved', duplicate: false });
  }

  settle(body, now) {
    const { id, actual } = body;
    if (typeof id !== 'string' || !validId.test(id) || !units(actual)) return reject('invalid_settlement');
    const request = this.first('SELECT * FROM requests WHERE id=?', id);
    if (!request) return reject('reservation_not_found', 404);
    if (actual > request.limit_units) return reject('settlement_above_reservation', 409);
    if (request.actual !== null) return request.actual === actual
      ? result({ state: 'settled', duplicate: true }) : reject('operation_conflict', 409);
    const actualPlan = Math.min(actual, request.plan_units);
    const actualExtra = actual - actualPlan;
    let unallocated = actualExtra;
    if (request.plan_units) {
      const plan = this.getPlan();
      for (const [kind, windowId] of [['session',request.session_id],['weekly',request.weekly_id]]) {
        const previous = this.first('SELECT * FROM windows WHERE id=?', windowId);
        this.run('UPDATE windows SET used = used + ?, reserved = reserved - ? WHERE id=?', actualPlan, request.plan_units, windowId);
        this.run('DELETE FROM windows WHERE id=? AND reserved=0 AND used=0', windowId);
        if (actualPlan && previous.ends_at > now && plan[kind] > 0) {
          const before = 100 * Math.max(0, plan[kind] - previous.used) / plan[kind];
          const after = 100 * Math.max(0, plan[kind] - previous.used - actualPlan) / plan[kind];
          for (const threshold of [20,10,0]) {
            if (before > threshold && after <= threshold) this.emit(`threshold:${windowId}:${threshold}`, 'quota_threshold',
              { window: kind, threshold, resets_at: previous.ends_at }, now);
          }
        }
      }
    }
    const allocations = this.all('SELECT * FROM credit_allocations WHERE request_id=? ORDER BY ordinal', id);
    for (const lot of allocations) {
      const charged = Math.min(unallocated, lot.units);
      // The unused part returns to the lot, unless the lot was revoked meanwhile (then it is forfeited).
      this.run('UPDATE credit_lots SET reserved = reserved - ?, available = available + CASE WHEN revoked_at IS NULL THEN ? ELSE 0 END WHERE id=?', lot.units, lot.units - charged, lot.lot_id);
      unallocated -= charged;
    }
    if (unallocated !== 0) throw new Error('Credit reservation inconsistent');
    this.run('UPDATE requests SET actual=? WHERE id=?', actual, id);
    this.emit('settle:' + id, 'usage_settled', { operation_id: id, plan_units: actualPlan, credit_units: actualExtra,
      session_id: request.session_id, weekly_id: request.weekly_id }, now);
    return result({ state: 'settled', duplicate: false });
  }

  async fetch(request) {
    const operation = new URL(request.url).pathname.slice(1);
    if (request.method !== 'POST' || !operations.has(operation)) return reject('not_found', 404);
    const body = await request.json().catch(() => null);
    const now = body?.now ?? Math.floor(Date.now() / 1000);
    if (!body || !Number.isSafeInteger(now) || now < 0 || now > 8_000_000_000) return reject('invalid_request');
    try {
      return this.storage.transactionSync(() => {
        switch (operation) {
          case 'snapshot': return this.snapshot(now,body.storage_limit_bytes);
          case 'plan': return this.setPlan(body, now);
          case 'credits': return this.addCredits(body, now);
          case 'credits-revoke': return this.revokeCredits(body, now);
          case 'admit': return this.admit(body, now);
          case 'settle': return this.settle(body, now);
          case 'outbox': return result({ events: this.all('SELECT * FROM quota_outbox ORDER BY seq LIMIT 32') });
          case 'ack':
            if (!Number.isSafeInteger(body.sequence) || body.sequence < 1) return reject('invalid_sequence');
            this.run('DELETE FROM quota_outbox WHERE seq <= ?', body.sequence);
            return result({ state: 'acknowledged' });
          case 'opt-in':
            if (typeof body.enabled !== 'boolean') return reject('invalid_preference');
            this.run('UPDATE plan SET allow_extra=? WHERE singleton=1', Number(body.enabled));
            return result({ allow_extra_usage: body.enabled });
          default:
            if (resetMeterOperations.includes(operation)) return resetMeterOperation(this, operation, body, now);
            return operation.startsWith('storage-meter-') ? executeMeter(this,operation.slice(14),body,now)
              : storageOperation(this,operation,body,now);
        }
      });
    } catch { return reject('quota_storage_unavailable', 503); }
  }
}

export function userQuotaCall(env, userUuid, route, body = {}) {
  if (!env.USER_QUOTA) return Promise.resolve(reject('quota_unavailable', 503));
  const stub = env.USER_QUOTA.get(env.USER_QUOTA.idFromName(userUuid));
  return stub.fetch(new Request('https://quota.internal/' + route, { method: 'POST', body: JSON.stringify(body) }));
}
