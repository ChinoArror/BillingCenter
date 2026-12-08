-- AI allowance and storage capacity for the platform Owner account ("admin"), set by the Owner in Billing.
-- The Owner has no purchases, so these replace the plan-derived allowance for that one account.
CREATE TABLE owner_allowance (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    session_units INTEGER NOT NULL DEFAULT 0 CHECK (session_units >= 0),
    weekly_units INTEGER NOT NULL DEFAULT 0 CHECK (weekly_units >= 0),
    storage_bytes INTEGER NOT NULL DEFAULT 0 CHECK (storage_bytes >= 0),
    version INTEGER NOT NULL,
    reason TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
