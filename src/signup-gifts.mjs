const claimQuery = 'SELECT * FROM signup_gift_claims WHERE campaign_id = ? AND signup_id = ?';

export async function reserveSignupGift(db, campaignId, signupId, at, codeHash = null) {
  // Inventory and reservation are checked in one write statement.
  await db.prepare(`
    INSERT INTO signup_gift_claims (campaign_id, signup_id, campaign_version, benefits_json, state, updated_at, code_hash)
    SELECT c.campaign_id, ?, c.version, c.benefits_json, 'reserved', ?, ?
    FROM signup_gift_campaigns c
    WHERE c.campaign_id = ? AND c.enabled = 1 ${codeHash ? `
      AND NOT EXISTS (SELECT 1 FROM signup_gift_aborts WHERE signup_id = ?)
      AND NOT EXISTS (SELECT 1 FROM signup_gift_claims WHERE signup_id = ?)
      AND NOT EXISTS (SELECT 1 FROM signup_gift_claims used WHERE used.code_hash = ? AND used.state <> 'released')
      AND EXISTS (SELECT 1 FROM signup_gift_codes k WHERE k.campaign_id=c.campaign_id AND k.code_hash=?
        AND k.revoked_at IS NULL AND k.not_before<=? AND k.expires_at>?)
      AND json_type(c.benefits_json,'$.lifetime_app_ids')='array'
      AND json_array_length(c.benefits_json,'$.lifetime_app_ids') BETWEEN 1 AND 32
      AND NOT EXISTS (SELECT 1 FROM json_each(c.benefits_json) WHERE key<>'lifetime_app_ids')
      AND NOT EXISTS (SELECT 1 FROM json_each(c.benefits_json,'$.lifetime_app_ids') x WHERE x.type<>'text' OR NOT EXISTS
        (SELECT 1 FROM registered_apps a WHERE a.app_id=x.value AND a.status='active' AND a.access_model='lifetime'))` : ''} AND (
      SELECT COUNT(*) FROM signup_gift_claims r
      WHERE r.campaign_id = c.campaign_id AND r.state <> 'released'
    ) < c.capacity
    ON CONFLICT(campaign_id, signup_id) DO NOTHING
  `).bind(signupId, at, codeHash, campaignId, ...(codeHash ? [signupId,signupId,codeHash,codeHash,at,at] : [])).run()
    // A concurrent claim of the same code loses on the partial unique index; it simply is not reserved.
    .catch(error => { if (!/UNIQUE/i.test(String(error?.message))) throw error; });
  return db.prepare(claimQuery).bind(campaignId, signupId).first();
}

export async function resolveSignupGift(db, campaignId, signupId, fact, at) {
  if (fact.type === 'committed') {
    if (!fact.userUuid) throw new TypeError('Committed signup requires a trusted user UUID');
    // This method accepts durable facts from AuthCenter, never browser input.
    await db.batch([
      db.prepare(`
        UPDATE signup_gift_claims SET state = 'committed', user_uuid = ?, updated_at = ?
        WHERE campaign_id = ? AND signup_id = ? AND state IN ('reserved','reconcile_required')
      `).bind(fact.userUuid, at, campaignId, signupId),
      db.prepare(`
        INSERT INTO signup_gift_outbox (campaign_id, signup_id, user_uuid, campaign_version, benefits_json, created_at)
        SELECT campaign_id, signup_id, user_uuid, campaign_version, benefits_json, ?
        FROM signup_gift_claims WHERE campaign_id = ? AND signup_id = ? AND user_uuid = ? AND state = 'committed'
        ON CONFLICT(campaign_id, signup_id) DO NOTHING
      `).bind(at, campaignId, signupId, fact.userUuid),
    ]);
  } else if (fact.type === 'aborted' || fact.type === 'unknown') {
    const state = fact.type === 'aborted' ? 'released' : 'reconcile_required';
    await db.prepare(`
      UPDATE signup_gift_claims SET state = ?, updated_at = ?
      WHERE campaign_id = ? AND signup_id = ? AND state IN ('reserved','reconcile_required')
    `).bind(state, at, campaignId, signupId).run();
  } else {
    throw new TypeError('Unrecognized signup fact');
  }
  const claim = await db.prepare(claimQuery).bind(campaignId, signupId).first();
  const conflict = Boolean(claim) && (
    (fact.type === 'committed' && claim.user_uuid !== fact.userUuid) ||
    (fact.type === 'aborted' && claim.user_uuid !== null)
  );
  return { claim, conflict };
}
