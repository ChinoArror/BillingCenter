const claimQuery = 'SELECT * FROM signup_gift_claims WHERE campaign_id = ? AND signup_id = ?';

export async function reserveSignupGift(db, campaignId, signupId, at) {
  // Inventory and reservation are checked in one write statement.
  await db.prepare(`
    INSERT INTO signup_gift_claims (campaign_id, signup_id, campaign_version, benefits_json, state, updated_at)
    SELECT c.campaign_id, ?, c.version, c.benefits_json, 'reserved', ?
    FROM signup_gift_campaigns c
    WHERE c.campaign_id = ? AND c.enabled = 1 AND (
      SELECT COUNT(*) FROM signup_gift_claims r
      WHERE r.campaign_id = c.campaign_id AND r.state <> 'released'
    ) < c.capacity
    ON CONFLICT(campaign_id, signup_id) DO NOTHING
  `).bind(signupId, at, campaignId).run();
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
