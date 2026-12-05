CREATE TABLE storage_policy_versions (
    app_id TEXT NOT NULL REFERENCES registered_apps(app_id),
    policy_id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK(version >= 1),
    policy_json TEXT NOT NULL CHECK(json_valid(policy_json)),
    updated_by TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT(unixepoch()),
    PRIMARY KEY (app_id,policy_id,version)
);

CREATE TABLE storage_capacity_grants (
    grant_id TEXT PRIMARY KEY,
    user_uuid TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes BETWEEN 0 AND 9007199254740991),
    expires_at INTEGER,
    revoked_at INTEGER
);
CREATE INDEX storage_capacity_grants_user ON storage_capacity_grants(user_uuid,expires_at,revoked_at);

ALTER TABLE registered_apps ADD COLUMN storage_policy_id TEXT;
ALTER TABLE registered_apps ADD COLUMN storage_protocol_version INTEGER;
ALTER TABLE registered_apps ADD COLUMN storage_enabled INTEGER CHECK(storage_enabled IN (0,1));

ALTER TABLE billing_admin_roles RENAME TO previous_billing_admin_roles;
CREATE TABLE billing_admin_roles (
    user_uuid TEXT NOT NULL,
    scope TEXT NOT NULL CHECK(scope IN ('catalog:write','payments:refund','storage:admin')),
    granted_at INTEGER NOT NULL DEFAULT(unixepoch()),
    revoked_at INTEGER,
    PRIMARY KEY(user_uuid,scope)
);
INSERT INTO billing_admin_roles SELECT * FROM previous_billing_admin_roles;
DROP TABLE previous_billing_admin_roles;
