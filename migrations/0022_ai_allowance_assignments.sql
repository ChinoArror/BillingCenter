-- AI allowance assignment: which 5-hour and weekly allowance (in weighted usage units) each person's quota object
-- carries, derived from their active subscription entitlements. Additive only; no existing data is changed.
-- state: applied (the quota object holds this version), pending (to be pushed or recomputed), conflict (more than
-- one active subscription carries a different allowance; no aggregation rule exists, an administrator decides).
CREATE TABLE ai_allowance_assignments (
    user_uuid TEXT PRIMARY KEY,
    version INTEGER NOT NULL CHECK (version >= 1),
    session_units INTEGER NOT NULL CHECK (session_units >= 0),
    weekly_units INTEGER NOT NULL CHECK (weekly_units >= 0),
    source_plan_id TEXT,
    source_entitlement_id TEXT,
    valid_until INTEGER,
    state TEXT NOT NULL CHECK (state IN ('applied','pending','conflict')),
    detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
    applied_at INTEGER,
    updated_at INTEGER NOT NULL
);
CREATE INDEX ai_allowance_due ON ai_allowance_assignments(state, valid_until);
