const json = (value, status = 200, headers = {}) => Response.json(value, { status, headers });
const safe = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max;
const dayInPacific = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', dateStyle: 'short' });

export class ProviderRate {
  constructor(state) {
    this.storage = state.storage;
    this.exec(`CREATE TABLE IF NOT EXISTS admissions (id TEXT PRIMARY KEY, admitted_at INTEGER NOT NULL,
      pacific_day TEXT NOT NULL, units INTEGER NOT NULL)`);
    this.exec('CREATE INDEX IF NOT EXISTS admissions_minute ON admissions(admitted_at)');
    this.exec('CREATE INDEX IF NOT EXISTS admissions_by_day ON admissions(pacific_day)');
  }

  exec(sql, ...values) { return this.storage.sql.exec(sql, ...values).toArray(); }

  async fetch(request) {
    if (request.method !== 'POST') return json({ code: 'method_not_allowed' }, 405);
    const body = await request.json().catch(() => null);
    if (typeof body?.id !== 'string' || !/^[A-Za-z0-9_-]{12,128}$/.test(body.id)
        || !safe(body.input_units, 100_000) || !safe(body.rpm, 1_000_000) || !safe(body.rpd, 100_000_000)
        || !safe(body.tpm, 1_000_000_000)) return json({ code: 'invalid_rate_policy' }, 400);
    const clock = Date.now();
    const day = dayInPacific.format(clock);
    return this.storage.transactionSync(() => {
      this.exec('DELETE FROM admissions WHERE admitted_at < ?', clock - 26 * 3600_000);
      const prior = this.exec('SELECT id FROM admissions WHERE id = ?', body.id)[0];
      if (prior) return json({ code: 'provider_operation_conflict' }, 409);
      const [minute] = this.exec('SELECT COUNT(*) AS count, COALESCE(SUM(units),0) AS used FROM admissions WHERE admitted_at > ?', clock - 60_000);
      const [daily] = this.exec('SELECT COUNT(*) AS count FROM admissions WHERE pacific_day = ?', day);
      if (minute.count >= body.rpm || minute.used + body.input_units > body.tpm || daily.count >= body.rpd) {
        return json({ code: 'provider_rate_limited' }, 429, { 'retry-after': '60' });
      }
      this.exec('INSERT INTO admissions VALUES (?,?,?,?)', body.id, clock, day, body.input_units);
      return json({ accepted: true });
    });
  }
}
