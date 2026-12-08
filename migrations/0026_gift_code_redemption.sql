-- Gift codes can be redeemed by signed-in people (not only at registration), and redeemed codes can be revoked:
-- revocation ends what the code granted that is still unused (App access granted by that claim); nothing else changes.
ALTER TABLE signup_gift_claims ADD COLUMN source TEXT NOT NULL DEFAULT 'registration' CHECK (source IN ('registration','redeem'));
ALTER TABLE signup_gift_claims ADD COLUMN revoked_at INTEGER;
CREATE INDEX signup_gift_claims_user ON signup_gift_claims(user_uuid, state);
