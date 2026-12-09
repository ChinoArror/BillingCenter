-- Phase 2: AI credit top-up. The customer chooses an amount (HKD 30-500, whole dollars); credits = amount x the rate
-- the owner sets; the credits are valid for one year and generally not refundable. The offer stays hidden until an
-- administrator sets the rate and turns it on. Orders record the credits and rate quoted at checkout. Additive only.
CREATE TABLE credit_topup_settings (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  credits_per_hkd INTEGER CHECK (credits_per_hkd IS NULL OR credits_per_hkd BETWEEN 1 AND 1000000),
  updated_by TEXT,
  updated_at INTEGER
);
INSERT INTO credit_topup_settings (singleton) VALUES (1);
ALTER TABLE orders ADD COLUMN topup_credits INTEGER CHECK (topup_credits IS NULL OR topup_credits > 0);
ALTER TABLE orders ADD COLUMN topup_rate INTEGER;
