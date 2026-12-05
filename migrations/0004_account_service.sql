CREATE TABLE billing_login_intents (
    browser_hash TEXT PRIMARY KEY,
    state_hash TEXT NOT NULL,
    origin TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    return_path TEXT NOT NULL,
    verifier_ciphertext TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX billing_login_intents_expiry ON billing_login_intents(expires_at);

CREATE TABLE billing_web_sessions (
    session_hash TEXT PRIMARY KEY,
    user_uuid TEXT NOT NULL,
    auth_sid TEXT NOT NULL,
    origin TEXT NOT NULL,
    credentials_ciphertext TEXT NOT NULL,
    access_expires_at INTEGER NOT NULL,
    refresh_request_id TEXT,
    expires_at INTEGER NOT NULL
);
CREATE INDEX billing_web_sessions_expiry ON billing_web_sessions(expires_at);

CREATE TABLE billing_notification_preferences (
    user_uuid TEXT PRIMARY KEY,
    email_usage INTEGER NOT NULL DEFAULT 0 CHECK (email_usage IN (0,1)),
    email_app_updates INTEGER NOT NULL DEFAULT 0 CHECK (email_app_updates IN (0,1)),
    updated_at INTEGER NOT NULL
);

CREATE TABLE billing_notifications (
    notification_id TEXT PRIMARY KEY,
    user_uuid TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('billing','usage','storage','app_updates','system')),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    source_event_id TEXT NOT NULL,
    important INTEGER NOT NULL DEFAULT 0 CHECK (important IN (0,1)),
    created_at INTEGER NOT NULL,
    read_at INTEGER,
    UNIQUE (user_uuid, category, source_event_id)
);
CREATE INDEX billing_notifications_user ON billing_notifications(user_uuid, created_at DESC, notification_id);
