CREATE TABLE legacy_lifetime_imports (
    receipt_reference TEXT PRIMARY KEY,
    source_revision TEXT NOT NULL,
    user_uuid TEXT NOT NULL,
    app_id TEXT NOT NULL REFERENCES registered_apps(app_id),
    imported_at INTEGER NOT NULL DEFAULT (unixepoch())
);
