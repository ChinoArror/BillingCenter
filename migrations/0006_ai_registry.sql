CREATE TABLE ai_provider_limits (
    project_code TEXT NOT NULL,
    provider_model TEXT NOT NULL,
    rate_rpm INTEGER NOT NULL CHECK (rate_rpm > 0),
    rate_tpm INTEGER NOT NULL CHECK (rate_tpm > 0),
    rate_rpd INTEGER NOT NULL CHECK (rate_rpd > 0),
    PRIMARY KEY (project_code, provider_model)
);

CREATE TABLE ai_models (
    model_code TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    project_code TEXT NOT NULL,
    provider_model TEXT NOT NULL,
    max_input_bytes INTEGER NOT NULL CHECK (max_input_bytes BETWEEN 1 AND 65536),
    max_output_tokens INTEGER NOT NULL CHECK (max_output_tokens BETWEEN 1 AND 65536),
    reserve_units INTEGER NOT NULL CHECK (reserve_units BETWEEN 1 AND 1000000000),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
    FOREIGN KEY (project_code, provider_model) REFERENCES ai_provider_limits(project_code, provider_model)
);

CREATE TABLE quota_projection_subjects (
    user_uuid TEXT PRIMARY KEY,
    updated_at INTEGER NOT NULL,
    reconcile_at INTEGER NOT NULL
);
CREATE INDEX quota_projection_due ON quota_projection_subjects(reconcile_at, user_uuid);

CREATE TABLE quota_usage_events (
    user_uuid TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    event_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    PRIMARY KEY (user_uuid, sequence),
    UNIQUE (user_uuid, event_id)
);
