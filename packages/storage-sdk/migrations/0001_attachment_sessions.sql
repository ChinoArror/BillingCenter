CREATE TABLE aryuki_uploads (
    session_id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    client_operation TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    object_id TEXT NOT NULL,
    object_key TEXT NOT NULL UNIQUE,
    filename TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    base_generation INTEGER NOT NULL,
    policy_json TEXT NOT NULL CHECK(json_valid(policy_json)),
    mode TEXT NOT NULL CHECK(mode IN ('direct','proxy')),
    part_size INTEGER NOT NULL,
    part_count INTEGER NOT NULL,
    provider_upload_id TEXT,
    expires_at INTEGER NOT NULL,
    state TEXT NOT NULL,
    UNIQUE(owner,client_operation)
);
CREATE INDEX aryuki_uploads_expiry ON aryuki_uploads(state,expires_at);

CREATE TABLE aryuki_upload_parts (
    session_id TEXT NOT NULL REFERENCES aryuki_uploads(session_id) ON DELETE CASCADE,
    part_number INTEGER NOT NULL,
    etag TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    PRIMARY KEY(session_id,part_number)
);

CREATE TABLE aryuki_files (
    object_id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    filename TEXT NOT NULL,
    object_key TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    etag TEXT NOT NULL,
    generation INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('ready','deleting','deleted')),
    updated_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX aryuki_files_owner ON aryuki_files(owner,state,object_id);

CREATE TABLE aryuki_storage_cleanup (
    object_key TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
