-- V2.4 Billing operations: granular administrator scopes, unified audit, composite gifts,
-- generic meters, reset-card projections and the default lifetime price.
-- Additive except for the administrator role table rebuild, which copies every existing row.

ALTER TABLE billing_admin_roles RENAME TO previous_billing_admin_roles;
CREATE TABLE billing_admin_roles (
    user_uuid TEXT NOT NULL,
    scope TEXT NOT NULL CHECK(scope IN ('catalog:write','payments:refund','storage:admin','grants:write','operations:read')),
    granted_at INTEGER NOT NULL DEFAULT(unixepoch()),
    revoked_at INTEGER,
    PRIMARY KEY(user_uuid,scope)
);
INSERT INTO billing_admin_roles SELECT * FROM previous_billing_admin_roles;
DROP TABLE previous_billing_admin_roles;

CREATE TABLE billing_admin_audit (
    id TEXT PRIMARY KEY,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    subject TEXT,
    target TEXT,
    reason TEXT,
    detail_json TEXT CHECK(detail_json IS NULL OR json_valid(detail_json)),
    recorded_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX billing_admin_audit_recent ON billing_admin_audit(recorded_at DESC);
CREATE INDEX billing_admin_audit_subject ON billing_admin_audit(subject, recorded_at DESC);

-- Composite administrator gifts. One row per gift command; components are fulfilled idempotently
-- and retried individually. command_key makes repeated submissions return the same gift.
CREATE TABLE admin_gifts (
    gift_id TEXT PRIMARY KEY,
    command_key TEXT NOT NULL UNIQUE,
    target_uuid TEXT NOT NULL,
    operator TEXT NOT NULL,
    reason TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'admin_gift' CHECK(source IN ('admin_gift','registration_gift')),
    state TEXT NOT NULL CHECK(state IN ('pending','fulfilled','partial_failure')),
    fingerprint TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT(unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX admin_gifts_target ON admin_gifts(target_uuid, created_at DESC);
CREATE INDEX admin_gifts_pending ON admin_gifts(state, updated_at);

CREATE TABLE admin_gift_components (
    gift_id TEXT NOT NULL REFERENCES admin_gifts(gift_id),
    ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
    kind TEXT NOT NULL CHECK(kind IN ('lifetime_apps','credits','storage','reset_cards','immediate_reset','meter')),
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
    state TEXT NOT NULL CHECK(state IN ('pending','applied','no_op','failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    applied_at INTEGER,
    PRIMARY KEY(gift_id, ordinal)
);

-- Generic resource meters, unique per App and meter code, versioned.
CREATE TABLE resource_meters (
    app_id TEXT NOT NULL REFERENCES registered_apps(app_id),
    meter_code TEXT NOT NULL CHECK(length(meter_code) BETWEEN 1 AND 64),
    version INTEGER NOT NULL CHECK(version >= 1),
    display_name TEXT NOT NULL,
    unit TEXT NOT NULL,
    meter_kind TEXT NOT NULL CHECK(meter_kind IN ('consumable','capacity')),
    included_quantity INTEGER NOT NULL DEFAULT 0 CHECK(included_quantity BETWEEN 0 AND 1000000000000),
    reservation_ttl_seconds INTEGER NOT NULL DEFAULT 900 CHECK(reservation_ttl_seconds BETWEEN 60 AND 86400),
    state TEXT NOT NULL CHECK(state IN ('active','paused','retired')),
    updated_by TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT(unixepoch()),
    PRIMARY KEY(app_id, meter_code)
);

CREATE TABLE resource_meter_versions (
    app_id TEXT NOT NULL,
    meter_code TEXT NOT NULL,
    version INTEGER NOT NULL,
    definition_json TEXT NOT NULL CHECK(json_valid(definition_json)),
    recorded_at INTEGER NOT NULL DEFAULT(unixepoch()),
    PRIMARY KEY(app_id, meter_code, version)
);

-- D1 query projections fed by the UserQuota durable outbox.
CREATE TABLE reset_card_projection (
    card_id TEXT PRIMARY KEY,
    user_uuid TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('session','weekly','full','forgiveness')),
    state TEXT NOT NULL CHECK(state IN ('available','redeemed','revoked')),
    source TEXT NOT NULL,
    expires_at INTEGER,
    issued_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX reset_card_projection_user ON reset_card_projection(user_uuid, state);

CREATE TABLE meter_ledger_projection (
    event_id TEXT PRIMARY KEY,
    user_uuid TEXT NOT NULL,
    app_id TEXT NOT NULL,
    meter_code TEXT NOT NULL,
    operation TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    occurred_at INTEGER NOT NULL
);
CREATE INDEX meter_ledger_projection_user ON meter_ledger_projection(user_uuid, occurred_at DESC);

-- Versioned global default lifetime price. Amounts are entered by the owner; nothing is hardcoded.
CREATE TABLE default_lifetime_prices (
    version INTEGER PRIMARY KEY CHECK(version >= 1),
    currency TEXT NOT NULL CHECK(currency GLOB '[a-z][a-z][a-z]'),
    unit_amount INTEGER NOT NULL CHECK(unit_amount > 0 AND unit_amount <= 9007199254740991),
    tax_behavior TEXT NOT NULL CHECK(tax_behavior IN ('unspecified','inclusive','exclusive')),
    created_by TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
);

-- Durable product provisioning and retirement commands.
CREATE TABLE catalog_commands (
    command_id TEXT PRIMARY KEY,
    app_id TEXT REFERENCES registered_apps(app_id),
    product_id TEXT,
    command TEXT NOT NULL CHECK(command IN ('provision_lifetime','retire_product','restore_product')),
    generation INTEGER NOT NULL CHECK(generation >= 1),
    state TEXT NOT NULL CHECK(state IN ('pending','configuration_required','completed','failed','cancelled')),
    detail_json TEXT CHECK(detail_json IS NULL OR json_valid(detail_json)),
    created_at INTEGER NOT NULL DEFAULT(unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT(unixepoch()),
    UNIQUE(command, app_id, product_id, generation)
);

CREATE TABLE product_retirement_jobs (
    product_id TEXT NOT NULL REFERENCES products(product_id),
    generation INTEGER NOT NULL,
    reason TEXT NOT NULL,
    operator TEXT NOT NULL,
    retired_requested_at INTEGER NOT NULL,
    retire_after INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('scheduled','executing','unknown','archived','deleted','cancelled','failed')),
    lease_id TEXT,
    lease_until INTEGER,
    last_error TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(product_id, generation)
);
CREATE INDEX product_retirement_due ON product_retirement_jobs(state, retire_after);
