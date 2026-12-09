-- Phase 1 steps 2-5, one rebuild of the gift tables (data kept):
--  * revocation: gift states 'revoking'/'revoked' with who, when and why; component states 'cancelled'/'revoked' with
--    what was reclaimed;
--  * origins for later steps: gift codes, automatic rules and custom products (origin_ref = code, rule event or order).
-- The new components table references admin_gifts_v2, so no constraint points at the old tables when they are dropped;
-- renaming admin_gifts_v2 to admin_gifts updates that reference.

CREATE TABLE admin_gifts_v2 (
    gift_id TEXT PRIMARY KEY,
    command_key TEXT NOT NULL UNIQUE,
    target_uuid TEXT NOT NULL,
    operator TEXT NOT NULL,
    reason TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'admin_gift' CHECK(source IN ('admin_gift','registration_gift','gift_code','gift_rule','gift_product')),
    state TEXT NOT NULL CHECK(state IN ('pending','fulfilled','partial_failure','revoking','revoked')),
    fingerprint TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT(unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT(unixepoch()),
    template_id TEXT,
    template_version INTEGER,
    send_id TEXT,
    origin_ref TEXT,
    revoked_at INTEGER,
    revoked_by TEXT,
    revoke_reason TEXT
);
INSERT INTO admin_gifts_v2 (gift_id,command_key,target_uuid,operator,reason,source,state,fingerprint,created_at,updated_at,template_id,template_version,send_id)
  SELECT gift_id,command_key,target_uuid,operator,reason,source,state,fingerprint,created_at,updated_at,template_id,template_version,send_id FROM admin_gifts;

CREATE TABLE admin_gift_components_v2 (
    gift_id TEXT NOT NULL REFERENCES admin_gifts_v2(gift_id),
    ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
    kind TEXT NOT NULL CHECK(kind IN ('lifetime_apps','credits','storage','reset_cards','immediate_reset','meter')),
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
    state TEXT NOT NULL CHECK(state IN ('pending','applied','no_op','failed','cancelled','revoked')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    applied_at INTEGER,
    reclaimed_json TEXT CHECK(reclaimed_json IS NULL OR json_valid(reclaimed_json)),
    revoked_at INTEGER,
    PRIMARY KEY(gift_id, ordinal)
);
INSERT INTO admin_gift_components_v2 (gift_id,ordinal,kind,payload_json,state,attempts,last_error,applied_at)
  SELECT gift_id,ordinal,kind,payload_json,state,attempts,last_error,applied_at FROM admin_gift_components;

DROP TABLE admin_gift_components;
DROP TABLE admin_gifts;
ALTER TABLE admin_gifts_v2 RENAME TO admin_gifts;
ALTER TABLE admin_gift_components_v2 RENAME TO admin_gift_components;
CREATE INDEX admin_gifts_target ON admin_gifts(target_uuid, created_at DESC);
CREATE INDEX admin_gifts_pending ON admin_gifts(state, updated_at);
CREATE INDEX admin_gifts_send ON admin_gifts(send_id);
CREATE INDEX admin_gifts_origin ON admin_gifts(source, origin_ref);
