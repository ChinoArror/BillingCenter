const json = (value, status = 200, headers = {}) => Response.json(value, { status, headers });
const safe = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max;
const optional = (n, max) => n === undefined || n === null || safe(n, max);
const dayInPacific = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', dateStyle: 'short' });
// An admission that is never released (lost Worker) stops counting toward concurrency after this lease.
const LEASE_MS = 10 * 60_000;

// One object per (project, upstream model): every alias mapped to the same upstream model and
// project shares these limits. Requests per minute/day, tokens per minute, concurrency and optional
// daily token and cost caps are enforced at admission; actual tokens and cost are recorded on release.
export class ProviderRate {
  constructor(state) {
    this.storage = state.storage;
    this.exec(`CREATE TABLE IF NOT EXISTS admissions (id TEXT PRIMARY KEY, admitted_at INTEGER NOT NULL,
      pacific_day TEXT NOT NULL, units INTEGER NOT NULL)`);
    for (const column of ['released INTEGER NOT NULL DEFAULT 0', 'tokens INTEGER NOT NULL DEFAULT 0', 'cost INTEGER NOT NULL DEFAULT 0']) {
      try { this.exec('ALTER TABLE admissions ADD COLUMN ' + column); } catch { /* Column already present. */ }
    }
    this.exec('CREATE INDEX IF NOT EXISTS admissions_minute ON admissions(admitted_at)');
    this.exec('CREATE INDEX IF NOT EXISTS admissions_by_day ON admissions(pacific_day)');
  }

  exec(sql, ...values) { return this.storage.sql.exec(sql, ...values).toArray(); }

  async fetch(request) {
    if (request.method !== 'POST') return json({ code: 'method_not_allowed' }, 405);
    const body = await request.json().catch(() => null);
    if (typeof body?.id !== 'string' || !/^[A-Za-z0-9_-]{12,128}$/.test(body.id)) return json({ code: 'invalid_rate_policy' }, 400);
    if (new URL(request.url).pathname === '/release') return this.release(body);
    if (!safe(body.input_units, 100_000) || !safe(body.rpm, 1_000_000) || !safe(body.rpd, 100_000_000)
        || !safe(body.tpm, 1_000_000_000) || !optional(body.concurrency, 1000) || !optional(body.daily_token_cap, 1e13)
        || !optional(body.daily_cost_cap, 1e13) || !(body.estimated_cost === undefined || (Number.isSafeInteger(body.estimated_cost) && body.estimated_cost >= 0))) {
      return json({ code: 'invalid_rate_policy' }, 400);
    }
    const clock = Date.now();
    const day = dayInPacific.format(clock);
    return this.storage.transactionSync(() => {
      this.exec('DELETE FROM admissions WHERE admitted_at < ?', clock - 26 * 3600_000);
      const prior = this.exec('SELECT id FROM admissions WHERE id = ?', body.id)[0];
      if (prior) return json({ code: 'provider_operation_conflict' }, 409);
      const [minute] = this.exec('SELECT COUNT(*) AS count, COALESCE(SUM(units),0) AS used FROM admissions WHERE admitted_at > ?', clock - 60_000);
      const [daily] = this.exec(`SELECT COUNT(*) AS count, COALESCE(SUM(CASE WHEN released = 1 THEN tokens ELSE units END),0) AS tokens,
        COALESCE(SUM(cost),0) AS cost FROM admissions WHERE pacific_day = ?`, day);
      const [inflight] = this.exec('SELECT COUNT(*) AS count FROM admissions WHERE released = 0 AND admitted_at > ?', clock - LEASE_MS);
      const limited = (code, retry) => json({ code }, 429, { 'retry-after': String(retry) });
      if (minute.count >= body.rpm || minute.used + body.input_units > body.tpm) return limited('provider_rate_limited', 60);
      if (daily.count >= body.rpd) return limited('provider_daily_limit', 3600);
      if (body.concurrency && inflight.count >= body.concurrency) return limited('provider_concurrency_limited', 5);
      if (body.daily_token_cap && daily.tokens + body.input_units > body.daily_token_cap) return limited('provider_token_cap_reached', 3600);
      if (body.daily_cost_cap && daily.cost + (body.estimated_cost ?? 0) > body.daily_cost_cap) return limited('provider_cost_cap_reached', 3600);
      this.exec('INSERT INTO admissions (id,admitted_at,pacific_day,units,released,tokens,cost) VALUES (?,?,?,?,0,0,?)',
        body.id, clock, day, body.input_units, body.estimated_cost ?? 0);
      return json({ accepted: true });
    });
  }

  release(body) {
    const tokens = Number.isSafeInteger(body.tokens) && body.tokens >= 0 ? body.tokens : null;
    const cost = Number.isSafeInteger(body.cost) && body.cost >= 0 ? body.cost : null;
    return this.storage.transactionSync(() => {
      // Unknown usage keeps the admission estimate so caps stay conservative.
      this.exec(`UPDATE admissions SET released = 1, tokens = COALESCE(?, units), cost = COALESCE(?, cost) WHERE id = ? AND released = 0`,
        tokens, cost, body.id);
      return json({ released: true });
    });
  }
}
