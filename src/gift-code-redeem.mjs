// "Redeem gift code" for signed-in people. A gift code is single-use; one person can redeem several codes and their
// benefits add up (an App already owned is not granted twice). Uses the same claim → commit → delivery path as gifts
// claimed at registration, so campaign capacity, the code window and revocation behave the same way.
import { accountPrincipal, apiError, noStore, validWriteOrigin } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { reserveSignupGift, resolveSignupGift } from './signup-gifts.mjs';
import { fulfillSignupGifts } from './signup-gift-service.mjs';

const encoder = new TextEncoder();
const sha256 = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))), b => b.toString(16).padStart(2, '0')).join('');

export async function giftCodeRoute(path, request, env, ingress) {
  if (path !== '/v1/me/gift-codes' && path !== '/v1/me/gift-codes/redeem') return null;
  const principal = await accountPrincipal(request, env, ingress);
  if (principal instanceof Response) return principal;
  if (principal.userUuid === 'admin') return apiError('personal_account_required', 403);
  const db = env.DB;
  if (path === '/v1/me/gift-codes') {
    if (request.method !== 'GET') return apiError('method_not_allowed', 405);
    const { results } = await db.prepare(`SELECT c.signup_id AS redemption_id, c.campaign_id, k.label, c.benefits_json, c.state, c.source, c.updated_at, c.revoked_at
      FROM signup_gift_claims c LEFT JOIN signup_gift_campaigns k USING(campaign_id) WHERE c.user_uuid = ? ORDER BY c.updated_at DESC LIMIT 100`).bind(principal.userUuid).all();
    return Response.json({ items: results.map(({ benefits_json, ...row }) => ({ ...row, lifetime_app_ids: JSON.parse(benefits_json).lifetime_app_ids ?? [] })) }, { headers: noStore });
  }
  if (request.method !== 'POST') return apiError('method_not_allowed', 405);
  if (!validWriteOrigin(request, ingress)) return apiError('invalid_origin', 403);
  if (env.SIGNUP_GIFTS_ENABLED !== 'true') return apiError('gift_codes_unavailable', 503);
  const body = await readJsonBody(request, 1024);
  const code = typeof body?.code === 'string' ? body.code.trim() : '';
  if (!/^ag_[A-Za-z0-9_-]{22,64}$/.test(code)) return apiError('gift_code_invalid', 400);
  const codeHash = await sha256(code);
  const row = await db.prepare('SELECT campaign_id FROM signup_gift_codes WHERE code_hash = ?').bind(codeHash).first();
  if (!row) return apiError('gift_code_invalid', 404);
  const at = Math.floor(Date.now() / 1000);
  const redemptionId = crypto.randomUUID();
  const claim = await reserveSignupGift(db, row.campaign_id, redemptionId, at, codeHash);
  if (!['reserved', 'reconcile_required'].includes(claim?.state)) {
    const used = await db.prepare(`SELECT 1 FROM signup_gift_claims WHERE code_hash = ? AND state <> 'released'`).bind(codeHash).first();
    return apiError(used ? 'gift_code_used' : 'gift_code_unavailable', 409);
  }
  await db.prepare(`UPDATE signup_gift_claims SET source = 'redeem' WHERE campaign_id = ? AND signup_id = ?`).bind(row.campaign_id, redemptionId).run();
  const result = await resolveSignupGift(db, row.campaign_id, redemptionId, { type: 'committed', userUuid: principal.userUuid }, at);
  if (result.conflict) return apiError('gift_code_unavailable', 409);
  await fulfillSignupGifts(db);
  const done = await db.prepare(`SELECT c.state, c.benefits_json, k.label FROM signup_gift_claims c LEFT JOIN signup_gift_campaigns k USING(campaign_id)
    WHERE c.campaign_id = ? AND c.signup_id = ?`).bind(row.campaign_id, redemptionId).first();
  return Response.json({ ok: true, redemption_id: redemptionId, state: done?.state, label: done?.label ?? null,
    lifetime_app_ids: JSON.parse(done?.benefits_json ?? '{}').lifetime_app_ids ?? [] }, { headers: noStore });
}
