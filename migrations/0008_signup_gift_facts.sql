CREATE TABLE signup_gift_codes (
    code_hash TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES signup_gift_campaigns(campaign_id),
    not_before INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK (expires_at > not_before),
    revoked_at INTEGER
);

CREATE INDEX signup_gift_claim_signup ON signup_gift_claims(signup_id);

CREATE TABLE signup_gift_aborts (
    signup_id TEXT PRIMARY KEY,
    aborted_at INTEGER NOT NULL
);

ALTER TABLE signup_gift_outbox ADD COLUMN next_attempt_at INTEGER NOT NULL DEFAULT 0;
