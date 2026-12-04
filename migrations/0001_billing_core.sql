CREATE TABLE registered_apps (
    app_id TEXT PRIMARY KEY,
    registry_version INTEGER NOT NULL,
    access_model TEXT NOT NULL CHECK (access_model IN ('free','restricted','lifetime','subscription')),
    status TEXT NOT NULL CHECK (status IN ('active','paused','archived'))
);

CREATE TABLE app_entitlements (
    entitlement_id TEXT PRIMARY KEY,
    user_uuid TEXT NOT NULL,
    app_id TEXT NOT NULL REFERENCES registered_apps(app_id),
    source TEXT NOT NULL,
    source_event_id TEXT NOT NULL,
    permanent INTEGER NOT NULL DEFAULT 0 CHECK (permanent IN (0,1)),
    valid_until INTEGER,
    revoked_at INTEGER,
    UNIQUE(user_uuid, app_id, source, source_event_id)
);
CREATE INDEX app_entitlements_lookup ON app_entitlements(user_uuid, app_id, revoked_at);

CREATE TABLE signup_gift_campaigns (
    campaign_id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    capacity INTEGER NOT NULL CHECK (capacity >= 0),
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    benefits_json TEXT NOT NULL CHECK (json_valid(benefits_json))
);

CREATE TABLE signup_gift_claims (
    campaign_id TEXT NOT NULL REFERENCES signup_gift_campaigns(campaign_id),
    signup_id TEXT NOT NULL,
    campaign_version INTEGER NOT NULL,
    benefits_json TEXT NOT NULL CHECK (json_valid(benefits_json)),
    state TEXT NOT NULL CHECK (state IN ('reserved','reconcile_required','committed','fulfilled','released')),
    user_uuid TEXT,
    updated_at INTEGER NOT NULL,
    CHECK ((state IN ('committed','fulfilled')) = (user_uuid IS NOT NULL)),
    PRIMARY KEY (campaign_id, signup_id)
);
CREATE INDEX signup_gift_inventory ON signup_gift_claims(campaign_id, state);

CREATE TABLE signup_gift_outbox (
    campaign_id TEXT NOT NULL,
    signup_id TEXT NOT NULL,
    user_uuid TEXT NOT NULL,
    campaign_version INTEGER NOT NULL,
    benefits_json TEXT NOT NULL CHECK (json_valid(benefits_json)),
    created_at INTEGER NOT NULL,
    delivered_at INTEGER,
    PRIMARY KEY (campaign_id, signup_id),
    FOREIGN KEY (campaign_id, signup_id) REFERENCES signup_gift_claims(campaign_id, signup_id)
);
