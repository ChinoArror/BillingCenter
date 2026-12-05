import { apiError, noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { reserveSignupGift, resolveSignupGift } from './signup-gifts.mjs';

export const signupBindingHost = 'billing-signup.internal';
const encoder = new TextEncoder();
const digest = async value => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const id = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

async function authenticated(request, env) {
  const key = env.SIGNUP_GIFT_SERVICE_TOKEN;
  const header = request.headers.get('authorization') ?? '';
  if (typeof key !== 'string' || key.length < 32 || header.length > 512) return false;
  const [a, b] = await Promise.all([digest(header), digest('Bearer ' + key)]);
  return a.reduce((difference, byte, index) => difference | (byte ^ b[index]), 0) === 0;
}

export async function signupGiftService(request, env) {
  if (request.method !== 'POST' || !await authenticated(request, env)) return apiError('not_found', 404);
  const body = await readJsonBody(request, 1024);
  if (typeof body?.signup_id !== 'string' || !id.test(body.signup_id)) return apiError('invalid_signup', 400);
  const db = env.DB;
  const at = Math.floor(Date.now() / 1000);
  const signupId = body.signup_id;
  switch (new URL(request.url).pathname) {
    case '/reserve': {
      if (env.SIGNUP_GIFTS_ENABLED !== 'true') return apiError('gift_unavailable', 503);
      if (typeof body.code !== 'string' || !/^ag_[A-Za-z0-9_-]{22,64}$/.test(body.code)) return apiError('gift_unavailable', 409);
      const codeHash = Array.from(await digest(body.code), byte => byte.toString(16).padStart(2, '0')).join('');
      const code = await db.prepare('SELECT campaign_id FROM signup_gift_codes WHERE code_hash=?').bind(codeHash).first();
      if (!code) return apiError('gift_unavailable', 409);
      const claim = await reserveSignupGift(db, code.campaign_id, signupId, at, codeHash);
      return ['reserved','reconcile_required'].includes(claim?.state) ? Response.json({ reserved: true }, { headers: noStore })
        : apiError('gift_unavailable', 409);
    }
    case '/fact': {
      if (!['committed','aborted'].includes(body.type)) return apiError('invalid_signup_fact', 400);
      if (body.type === 'committed' && body.user_uuid !== signupId) return apiError('invalid_signup_fact', 400);
      if (body.type === 'aborted') await db.prepare('INSERT OR IGNORE INTO signup_gift_aborts VALUES (?,?)').bind(signupId, at).run();
      const claim = await db.prepare('SELECT campaign_id FROM signup_gift_claims WHERE signup_id = ?').bind(signupId).first();
      if (!claim) return body.type === 'aborted' ? new Response(null, { status: 204, headers: noStore })
        : apiError('signup_claim_not_found', 409);
      const result = await resolveSignupGift(db, claim.campaign_id, signupId, { type: body.type, userUuid: body.user_uuid }, at);
      return result.conflict ? apiError('signup_fact_conflict', 409) : new Response(null, { status: 204, headers: noStore });
    }
    default:
      return apiError('not_found', 404);
  }
}

export async function fulfillSignupGifts(db) {
  const { results } = await db.prepare(`SELECT o.campaign_id,o.signup_id,o.benefits_json FROM signup_gift_outbox o
    JOIN signup_gift_claims c USING(campaign_id, signup_id)
    WHERE o.delivered_at IS NULL AND c.state='committed' AND o.next_attempt_at<=unixepoch()
    ORDER BY o.created_at LIMIT 40`).all();
  for (const row of results) {
    const ids = JSON.parse(row.benefits_json).lifetime_app_ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 32 || ids.some(value => typeof value !== 'string')) continue;
    const key = JSON.stringify([row.campaign_id, row.signup_id]);
    // The batch checks the whole app snapshot before issuing any of its permanent grants.
    await db.batch([
      db.prepare(`INSERT INTO app_entitlements (entitlement_id,user_uuid,app_id,source,source_event_id,permanent)
        SELECT json_array(?,a.app_id),o.user_uuid,a.app_id,'registration_gift',?,1
        FROM signup_gift_outbox o JOIN registered_apps a ON a.app_id IN (SELECT value FROM json_each(?, '$.lifetime_app_ids'))
        WHERE o.campaign_id=? AND o.signup_id=? AND o.delivered_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM json_each(?, '$.lifetime_app_ids') x WHERE NOT EXISTS
            (SELECT 1 FROM registered_apps active WHERE active.app_id=x.value AND active.status='active' AND active.access_model='lifetime'))
          AND NOT EXISTS (SELECT 1 FROM app_entitlements e WHERE e.user_uuid=o.user_uuid AND e.app_id=a.app_id
            AND e.permanent=1 AND e.revoked_at IS NULL)
        ON CONFLICT DO NOTHING`).bind(key,key,row.benefits_json,row.campaign_id,row.signup_id,row.benefits_json),
      db.prepare(`UPDATE signup_gift_outbox SET delivered_at=unixepoch() WHERE campaign_id=? AND signup_id=? AND delivered_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM json_each(benefits_json,'$.lifetime_app_ids') x WHERE NOT EXISTS
          (SELECT 1 FROM app_entitlements e WHERE e.user_uuid=signup_gift_outbox.user_uuid AND e.app_id=x.value
            AND e.permanent=1 AND e.revoked_at IS NULL))`).bind(row.campaign_id,row.signup_id),
      db.prepare(`UPDATE signup_gift_claims SET state='fulfilled',updated_at=unixepoch() WHERE campaign_id=? AND signup_id=? AND state='committed'
        AND EXISTS (SELECT 1 FROM signup_gift_outbox o WHERE o.campaign_id=signup_gift_claims.campaign_id
          AND o.signup_id=signup_gift_claims.signup_id AND o.delivered_at IS NOT NULL)`).bind(row.campaign_id,row.signup_id),
      db.prepare(`UPDATE signup_gift_outbox SET next_attempt_at=unixepoch()+900
        WHERE campaign_id=? AND signup_id=? AND delivered_at IS NULL`).bind(row.campaign_id,row.signup_id),
    ]);
  }
}
