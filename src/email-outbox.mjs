// Delivers opted-in notification emails through AuthCenter (Service Binding, Billing service credential).
// Outcomes: queued (AuthCenter accepted it), skipped (no verified address, suppressed recipient or a permanent 4xx),
// pending with backoff (network or 5xx), dead after the last attempt. AuthCenter de-duplicates by notification ID,
// so a retry after an unknown outcome never produces a second email.
const backoff = [60, 300, 1800, 7200, 21600];
export const maxOutboxAttempts = 6;

export async function drainEmailOutbox(env, limit = 20) {
  if (!env.AUTH_SERVICE || typeof env.BILLING_AUTH_SERVICE_TOKEN !== 'string' || !env.AUTH_SERVER_ORIGIN) return 0;
  const now = Math.floor(Date.now() / 1000);
  const { results } = await env.DB.prepare(`SELECT notification_id, user_uuid, category, title, body, attempts FROM billing_email_outbox
    WHERE state = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?`).bind(now, limit).all();
  for (const row of results) {
    let outcome = null;
    try {
      const response = await env.AUTH_SERVICE.fetch(new Request(new URL('/v2/auth/notify-email', env.AUTH_SERVER_ORIGIN), {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
        headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + env.BILLING_AUTH_SERVICE_TOKEN },
        body: JSON.stringify({ client_id: 'billing', user_uuid: row.user_uuid, title: row.title, message: row.body,
          action_url: `https://${env.PUBLIC_HOST || 'billing.aryuki.com'}/user?view=inbox`, dedupe_key: 'notice:' + row.notification_id }),
      }));
      if (response.ok) {
        const result = await response.json().catch(() => ({}));
        outcome = result.status === 'queued' ? ['queued', null] : ['skipped', String(result.status || 'not_queued')];
      } else if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        outcome = ['skipped', 'http_' + response.status];
      }
    } catch { outcome = null; }
    if (outcome) {
      await env.DB.prepare('UPDATE billing_email_outbox SET state = ?, last_error = ?, attempts = attempts + 1, updated_at = ? WHERE notification_id = ?')
        .bind(outcome[0], outcome[1], now, row.notification_id).run();
    } else {
      const attempts = row.attempts + 1;
      await env.DB.prepare('UPDATE billing_email_outbox SET state = ?, attempts = ?, next_attempt_at = ?, last_error = ?, updated_at = ? WHERE notification_id = ?')
        .bind(attempts >= maxOutboxAttempts ? 'dead' : 'pending', attempts, now + backoff[Math.min(attempts - 1, backoff.length - 1)],
          'delivery_service_unavailable', now, row.notification_id).run();
    }
  }
  return results.length;
}
