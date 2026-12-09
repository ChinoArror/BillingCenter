// Reset cards, direct resets and generic resource meters inside UserQuota.
// Every mutation runs inside the caller's transactionSync and emits a durable outbox event,
// so D1 projections can be rebuilt from the sequence without losing history.

export const resetMeterOperations = ['reset-issue','reset-revoke','reset-list','reset-redeem','reset-direct','meter-revoke',
  'meter-grant','meter-reserve','meter-commit','meter-release','meter-summary'];

export const resetMeterTables = [
  `CREATE TABLE IF NOT EXISTS reset_cards (id TEXT PRIMARY KEY, kind TEXT NOT NULL, source TEXT NOT NULL,
    state TEXT NOT NULL, expires_at INTEGER, issued_at INTEGER NOT NULL, redeemed_at INTEGER, redemption_id TEXT)`,
  `CREATE TABLE IF NOT EXISTS reset_events (id TEXT PRIMARY KEY, kind TEXT NOT NULL, origin TEXT NOT NULL,
    card_id TEXT, operator TEXT, detail TEXT NOT NULL, occurred_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS meter_grants (id TEXT PRIMARY KEY, app TEXT NOT NULL, meter TEXT NOT NULL,
    quantity INTEGER NOT NULL, expires_at INTEGER, created_at INTEGER NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS meter_grants_lookup ON meter_grants(app, meter)',
  `CREATE TABLE IF NOT EXISTS meter_state (app TEXT NOT NULL, meter TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0,
    reserved INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(app, meter))`,
  `CREATE TABLE IF NOT EXISTS meter_ops (operation_id TEXT NOT NULL, app TEXT NOT NULL, meter TEXT NOT NULL,
    quantity INTEGER NOT NULL, actual INTEGER, state TEXT NOT NULL, fingerprint TEXT NOT NULL, kind TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(app, operation_id))`,
  'CREATE INDEX IF NOT EXISTS meter_ops_open ON meter_ops(state, expires_at)',
];

const kinds = new Set(['session','weekly','full','forgiveness']);
const validId = /^[A-Za-z0-9_.:-]{1,160}$/;
const code = /^[a-z][a-z0-9_-]{0,63}$/;
const appId = /^[A-Za-z0-9_-]{1,96}$/;
const qty = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000_000;
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const fail = (codeName, status = 400) => json({ code: codeName }, status);

function cardView(row, now) {
  const expired = row.state === 'available' && row.expires_at !== null && row.expires_at <= now;
  return { card_id: row.id, kind: row.kind, state: expired ? 'expired' : row.state, source: row.source,
    expires_at: row.expires_at === null ? null : new Date(row.expires_at * 1000).toISOString(),
    issued_at: new Date(row.issued_at * 1000).toISOString(),
    redeemed_at: row.redeemed_at === null ? null : new Date(row.redeemed_at * 1000).toISOString() };
}

// Applies a reset to the live windows. Session/weekly/full close the current window so the next
// effective consumption anchors a new window ID; in-flight requests keep settling against the
// original window rows. Forgiveness writes a compensating adjustment without moving time.
function applyReset(db, kind, now) {
  const targets = kind === 'full' || kind === 'forgiveness' ? ['session','weekly'] : [kind];
  const affected = [];
  for (const windowKind of targets) {
    const row = db.window(windowKind, now);
    if (!row || row.used <= 0) continue;
    if (kind === 'forgiveness') {
      db.run('UPDATE windows SET used = 0 WHERE id = ?', row.id);
      affected.push({ window: windowKind, window_id: row.id, forgiven_units: row.used });
    } else {
      db.run('UPDATE windows SET ends_at = ? WHERE id = ?', now, row.id);
      affected.push({ window: windowKind, window_id: row.id, closed_used_units: row.used });
    }
  }
  return affected;
}

function issue(db, body, now) {
  const { id, kind, source, expires_at: expiry } = body;
  if (typeof id !== 'string' || !validId.test(id) || !kinds.has(kind) || typeof source !== 'string' || !/^[a-z_]{3,40}$/.test(source)
      || !(expiry === null || (Number.isSafeInteger(expiry) && expiry > now))) return fail('invalid_reset_card');
  const old = db.first('SELECT * FROM reset_cards WHERE id = ?', id);
  if (old) return old.kind === kind && old.expires_at === expiry ? json({ state: 'applied', duplicate: true, card: cardView(old, now) })
    : fail('reset_card_conflict', 409);
  db.run('INSERT INTO reset_cards (id,kind,source,state,expires_at,issued_at) VALUES (?,?,?,?,?,?)', id, kind, source, 'available', expiry, now);
  db.emit('reset-card:' + id, 'reset_card_issued', { card_id: id, kind, source, expires_at: expiry }, now);
  return json({ state: 'applied', duplicate: false, card: cardView(db.first('SELECT * FROM reset_cards WHERE id = ?', id), now) });
}

function revoke(db, body, now) {
  const card = typeof body.id === 'string' && db.first('SELECT * FROM reset_cards WHERE id = ?', body.id);
  if (!card) return fail('reset_card_not_found', 404);
  if (card.state === 'revoked') return json({ state: 'revoked', duplicate: true });
  if (card.state !== 'available') return fail('reset_card_not_revocable', 409);
  db.run("UPDATE reset_cards SET state = 'revoked' WHERE id = ?", card.id);
  db.emit('reset-card-revoke:' + card.id, 'reset_card_revoked', { card_id: card.id }, now);
  return json({ state: 'revoked', duplicate: false });
}

function redeem(db, body, now) {
  const { card_id: cardId, operation_id: operation } = body;
  if (typeof cardId !== 'string' || !validId.test(cardId) || typeof operation !== 'string' || !validId.test(operation)) {
    return fail('invalid_reset_redemption');
  }
  const card = db.first('SELECT * FROM reset_cards WHERE id = ?', cardId);
  if (!card) return fail('reset_card_not_found', 404);
  if (card.state === 'redeemed') return card.redemption_id === operation
    ? json({ state: 'redeemed', duplicate: true, card: cardView(card, now) }) : fail('reset_card_already_redeemed', 409);
  if (card.state !== 'available') return fail('reset_card_unavailable', 409);
  if (card.expires_at !== null && card.expires_at <= now) return fail('reset_card_expired', 409);
  const affected = applyReset(db, card.kind, now);
  if (!affected.length) return fail('reset_not_needed', 409);
  db.run("UPDATE reset_cards SET state = 'redeemed', redeemed_at = ?, redemption_id = ? WHERE id = ?", now, operation, card.id);
  db.run('INSERT INTO reset_events (id,kind,origin,card_id,detail,occurred_at) VALUES (?,?,?,?,?,?)',
    operation, card.kind, 'card', card.id, JSON.stringify(affected), now);
  db.emit('reset:' + operation, 'reset_applied', { operation_id: operation, kind: card.kind, origin: 'card', card_id: card.id, affected }, now);
  return json({ state: 'redeemed', duplicate: false, card: cardView(db.first('SELECT * FROM reset_cards WHERE id = ?', card.id), now), affected });
}

function direct(db, body, now) {
  const { operation_id: operation, kind, operator, force } = body;
  if (typeof operation !== 'string' || !validId.test(operation) || !kinds.has(kind) || typeof operator !== 'string' || !operator) {
    return fail('invalid_direct_reset');
  }
  const old = db.first('SELECT * FROM reset_events WHERE id = ?', operation);
  if (old) return old.kind === kind ? json({ state: old.origin === 'admin_noop' ? 'no_op' : 'applied', duplicate: true, affected: JSON.parse(old.detail) })
    : fail('operation_conflict', 409);
  const affected = applyReset(db, kind, now);
  const noop = !affected.length && force !== true;
  db.run('INSERT INTO reset_events (id,kind,origin,operator,detail,occurred_at) VALUES (?,?,?,?,?,?)',
    operation, kind, noop ? 'admin_noop' : 'admin', operator, JSON.stringify(affected), now);
  db.emit('reset:' + operation, 'reset_applied', { operation_id: operation, kind, origin: noop ? 'admin_noop' : 'admin', affected }, now);
  return json({ state: noop ? 'no_op' : 'applied', duplicate: false, affected });
}

function meterAvailable(db, app, meter, included, now) {
  const granted = db.first(`SELECT COALESCE(sum(quantity - reclaimed),0) AS total FROM meter_grants
    WHERE app = ? AND meter = ? AND (expires_at IS NULL OR expires_at > ?)`, app, meter, now).total;
  const state = db.first('SELECT used, reserved FROM meter_state WHERE app = ? AND meter = ?', app, meter) ?? { used: 0, reserved: 0 };
  const limit = granted + included;
  return { limit, used: state.used, reserved: state.reserved, available: Math.max(0, limit - state.used - state.reserved) };
}

function expireMeterReservations(db, now) {
  for (const op of db.all("SELECT * FROM meter_ops WHERE state = 'reserved' AND expires_at <= ? LIMIT 64", now)) {
    db.run("UPDATE meter_ops SET state = 'expired' WHERE app = ? AND operation_id = ?", op.app, op.operation_id);
    db.run('UPDATE meter_state SET reserved = reserved - ? WHERE app = ? AND meter = ?', op.quantity, op.app, op.meter);
    db.emit(`meter-expire:${op.app}:${op.operation_id}`, 'meter_released', { app: op.app, meter: op.meter, operation_id: op.operation_id, quantity: op.quantity, reason: 'expired' }, now);
  }
}

function meterInput(body) {
  const { app, meter } = body;
  return typeof app === 'string' && appId.test(app) && typeof meter === 'string' && code.test(meter);
}

function meterGrant(db, body, now) {
  const { id, quantity, expires_at: expiry } = body;
  if (!meterInput(body) || typeof id !== 'string' || !validId.test(id) || !qty(quantity) || !quantity
      || !(expiry === null || (Number.isSafeInteger(expiry) && expiry > now))) return fail('invalid_meter_grant');
  const old = db.first('SELECT * FROM meter_grants WHERE id = ?', id);
  if (old) return old.app === body.app && old.meter === body.meter && old.quantity === quantity && old.expires_at === expiry
    ? json({ state: 'applied', duplicate: true }) : fail('grant_conflict', 409);
  db.run('INSERT INTO meter_grants (id,app,meter,quantity,expires_at,created_at) VALUES (?,?,?,?,?,?)', id, body.app, body.meter, quantity, expiry, now);
  db.emit('meter-grant:' + id, 'meter_granted', { app: body.app, meter: body.meter, grant_id: id, quantity, expires_at: expiry }, now);
  return json({ state: 'applied', duplicate: false });
}

function meterReserve(db, body, now) {
  const { operation_id: operation, quantity, included, ttl_seconds: ttl, business_object: object, meter_kind: kind } = body;
  if (!meterInput(body) || typeof operation !== 'string' || !validId.test(operation) || !qty(quantity) || !quantity
      || !qty(included) || !Number.isSafeInteger(ttl) || ttl < 60 || ttl > 86400 || !['consumable','capacity'].includes(kind)
      || !(object === undefined || object === null || (typeof object === 'string' && validId.test(object)))) return fail('invalid_meter_reservation');
  const fingerprint = JSON.stringify([body.meter, quantity, object ?? null, kind]);
  const old = db.first('SELECT * FROM meter_ops WHERE app = ? AND operation_id = ?', body.app, operation);
  if (old) return old.fingerprint === fingerprint ? json({ state: old.state, duplicate: true, operation_id: operation,
    expires_at: new Date(old.expires_at * 1000).toISOString() }) : fail('operation_conflict', 409);
  expireMeterReservations(db, now);
  const balance = meterAvailable(db, body.app, body.meter, included, now);
  if (balance.available < quantity) return json({ code: 'meter_exhausted', available: balance.available }, 429);
  db.run('INSERT INTO meter_state (app,meter) VALUES (?,?) ON CONFLICT(app,meter) DO NOTHING', body.app, body.meter);
  db.run('UPDATE meter_state SET reserved = reserved + ? WHERE app = ? AND meter = ?', quantity, body.app, body.meter);
  db.run('INSERT INTO meter_ops (operation_id,app,meter,quantity,state,fingerprint,kind,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)',
    operation, body.app, body.meter, quantity, 'reserved', fingerprint, kind, now, now + ttl);
  return json({ state: 'reserved', duplicate: false, operation_id: operation, expires_at: new Date((now + ttl) * 1000).toISOString() });
}

function meterCommit(db, body, now) {
  const { operation_id: operation, actual } = body;
  if (!meterInput(body) || typeof operation !== 'string' || !validId.test(operation) || !qty(actual)) return fail('invalid_meter_commit');
  const op = db.first('SELECT * FROM meter_ops WHERE app = ? AND operation_id = ?', body.app, operation);
  if (!op || op.meter !== body.meter) return fail('meter_reservation_not_found', 404);
  if (op.state === 'committed') return op.actual === actual ? json({ state: 'committed', duplicate: true }) : fail('operation_conflict', 409);
  if (op.state !== 'reserved') return fail('meter_reservation_closed', 409);
  if (op.expires_at <= now) {
    expireMeterReservations(db, now);
    return fail('meter_reservation_expired', 409);
  }
  if (actual > op.quantity) return fail('commit_above_reservation', 409);
  db.run('UPDATE meter_state SET reserved = reserved - ?, used = used + ? WHERE app = ? AND meter = ?', op.quantity, actual, op.app, op.meter);
  db.run("UPDATE meter_ops SET state = 'committed', actual = ? WHERE app = ? AND operation_id = ?", actual, op.app, operation);
  db.emit(`meter-commit:${op.app}:${operation}`, 'meter_committed', { app: op.app, meter: op.meter, operation_id: operation, quantity: actual, kind: op.kind }, now);
  return json({ state: 'committed', duplicate: false });
}

function meterRelease(db, body, now) {
  const { operation_id: operation, reason } = body;
  if (!meterInput(body) || typeof operation !== 'string' || !validId.test(operation)
      || !['canceled','failed','object_deleted'].includes(reason)) return fail('invalid_meter_release');
  const op = db.first('SELECT * FROM meter_ops WHERE app = ? AND operation_id = ?', body.app, operation);
  if (!op || op.meter !== body.meter) return fail('meter_reservation_not_found', 404);
  if (op.state === 'released' || op.state === 'expired') return json({ state: 'released', duplicate: true });
  if (op.state === 'reserved') {
    db.run('UPDATE meter_state SET reserved = reserved - ? WHERE app = ? AND meter = ?', op.quantity, op.app, op.meter);
    db.run("UPDATE meter_ops SET state = 'released' WHERE app = ? AND operation_id = ?", op.app, operation);
    db.emit(`meter-release:${op.app}:${operation}`, 'meter_released', { app: op.app, meter: op.meter, operation_id: operation, quantity: op.quantity, reason }, now);
    return json({ state: 'released', duplicate: false });
  }
  // Committed capacity occupancy can be released once when the business object is removed.
  if (op.kind !== 'capacity' || reason !== 'object_deleted') return fail('meter_release_not_allowed', 409);
  db.run('UPDATE meter_state SET used = MAX(0, used - ?) WHERE app = ? AND meter = ?', op.actual, op.app, op.meter);
  db.run("UPDATE meter_ops SET state = 'released' WHERE app = ? AND operation_id = ?", op.app, operation);
  db.emit(`meter-release:${op.app}:${operation}`, 'meter_released', { app: op.app, meter: op.meter, operation_id: operation, quantity: op.actual, reason }, now);
  return json({ state: 'released', duplicate: false });
}

function meterSummary(db, body, now) {
  const definitions = Array.isArray(body.definitions) ? body.definitions : [];
  const items = [];
  for (const item of definitions) {
    if (!item || typeof item.app !== 'string' || typeof item.meter !== 'string' || !qty(item.included)) continue;
    const balance = meterAvailable(db, item.app, item.meter, item.included, now);
    items.push({ app_id: item.app, meter_code: item.meter, ...balance });
  }
  return json({ items });
}

// Gift revocation: reclaims a meter grant's units, at most what the person has left unused on that meter, so usage never
// ends above the limit. preview: true reports without changing anything. Units already used stay used.
function meterRevoke(db, body, now) {
  const grant = typeof body.id === 'string' && validId.test(body.id) && db.first('SELECT * FROM meter_grants WHERE id = ?', body.id);
  if (!grant) return json({ state: 'not_found', reclaimed: 0 });
  if (grant.revoked_at !== null) return json({ state: 'revoked', duplicate: true, granted: grant.quantity, reclaimed: grant.reclaimed });
  if (!qty(body.included)) return fail('invalid_meter_revoke');
  const balance = meterAvailable(db, grant.app, grant.meter, body.included, now);
  const live = grant.expires_at === null || grant.expires_at > now;
  const reclaimed = live ? Math.min(grant.quantity, balance.available) : 0;
  if (body.preview === true) return json({ state: 'preview', granted: grant.quantity, reclaimed, kept: grant.quantity - reclaimed, expired: !live });
  db.run('UPDATE meter_grants SET reclaimed = ?, revoked_at = ? WHERE id = ? AND revoked_at IS NULL', reclaimed, now, grant.id);
  db.emit('meter-revoke:' + grant.id, 'meter_grant_revoked', { app: grant.app, meter: grant.meter, grant_id: grant.id, reclaimed }, now);
  return json({ state: 'revoked', duplicate: false, granted: grant.quantity, reclaimed });
}

/** Columns added after the first release (applied once per quota object). */
export function extendGiftTables(db) {
  const meter = new Set(db.all('PRAGMA table_info(meter_grants)').map(column => column.name));
  if (!meter.has('reclaimed')) db.run('ALTER TABLE meter_grants ADD COLUMN reclaimed INTEGER NOT NULL DEFAULT 0');
  if (!meter.has('revoked_at')) db.run('ALTER TABLE meter_grants ADD COLUMN revoked_at INTEGER');
  const lots = new Set(db.all('PRAGMA table_info(credit_lots)').map(column => column.name));
  if (!lots.has('revoked_at')) db.run('ALTER TABLE credit_lots ADD COLUMN revoked_at INTEGER');
}

export function resetMeterOperation(db, operation, body, now) {
  switch (operation) {
    case 'reset-issue': return issue(db, body, now);
    case 'reset-revoke': return revoke(db, body, now);
    case 'reset-list': return json({ items: db.all('SELECT * FROM reset_cards ORDER BY issued_at DESC, id LIMIT 200').map(row => cardView(row, now)) });
    case 'reset-redeem': return redeem(db, body, now);
    case 'reset-direct': return direct(db, body, now);
    case 'meter-grant': return meterGrant(db, body, now);
    case 'meter-revoke': return meterRevoke(db, body, now);
    case 'meter-reserve': return meterReserve(db, body, now);
    case 'meter-commit': return meterCommit(db, body, now);
    case 'meter-release': return meterRelease(db, body, now);
    case 'meter-summary': return meterSummary(db, body, now);
    default: return fail('not_found', 404);
  }
}

export function availableResetCards(db, now) {
  return db.first(`SELECT count(*) AS available FROM reset_cards WHERE state = 'available'
    AND (expires_at IS NULL OR expires_at > ?)`, now).available;
}
