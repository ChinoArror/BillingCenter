-- Phase 1 step 3: gift codes built on saved gifts. Replaces the legacy sign-up gift / gift code system, whose tables are
-- removed (owner decision, 9 Dec; production held 1 campaign, 10 codes and no claims).
DROP TABLE IF EXISTS signup_gift_outbox;
DROP TABLE IF EXISTS signup_gift_claims;
DROP TABLE IF EXISTS signup_gift_codes;
DROP TABLE IF EXISTS signup_gift_aborts;
DROP TABLE IF EXISTS signup_gift_campaigns;

CREATE TABLE gift_code_batches (
  batch_id TEXT PRIMARY KEY,
  command_key TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  template_id TEXT NOT NULL REFERENCES gift_templates(template_id),
  template_version INTEGER NOT NULL,
  code_count INTEGER NOT NULL CHECK (code_count BETWEEN 1 AND 1000),
  expires_at INTEGER,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','revoked')),
  created_by TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  revoked_at INTEGER,
  revoked_by TEXT,
  revoke_reason TEXT
);
-- code_hash (SHA-256 of the normalised code) is used to redeem; code_cipher (AES-GCM, GIFT_CODE_KEY) lets administrators
-- view and export the full code at any time. Redemption never needs the key.
CREATE TABLE gift_codes (
  code_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES gift_code_batches(batch_id),
  code_hash TEXT NOT NULL UNIQUE,
  code_cipher TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'available' CHECK (state IN ('available','redeemed','revoked')),
  redeemed_by TEXT,
  redeemed_at INTEGER,
  gift_id TEXT,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX gift_codes_batch ON gift_codes(batch_id, state);
CREATE INDEX gift_codes_redeemer ON gift_codes(redeemed_by, redeemed_at DESC);
-- Failed redemption attempts per person and hour (guessing protection).
CREATE TABLE gift_code_attempts (
  user_uuid TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0
);
