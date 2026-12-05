-- Registration Gifts administration (moved from AuthCenter register codes). Additive columns only.
ALTER TABLE signup_gift_campaigns ADD COLUMN label TEXT;
ALTER TABLE signup_gift_campaigns ADD COLUMN updated_at INTEGER;
ALTER TABLE signup_gift_campaigns ADD COLUMN updated_by TEXT;
-- Codes are stored as SHA-256 hashes; code_hint keeps the last four characters for recognition only.
ALTER TABLE signup_gift_codes ADD COLUMN code_hint TEXT;
ALTER TABLE signup_gift_codes ADD COLUMN created_at INTEGER;
ALTER TABLE signup_gift_codes ADD COLUMN created_by TEXT;
CREATE INDEX signup_gift_codes_campaign ON signup_gift_codes(campaign_id, revoked_at);
-- Codes are single use: a claim records the code it consumed; a released claim frees the code again.
ALTER TABLE signup_gift_claims ADD COLUMN code_hash TEXT;
CREATE UNIQUE INDEX signup_gift_claims_code_once ON signup_gift_claims(code_hash)
  WHERE code_hash IS NOT NULL AND state <> 'released';
