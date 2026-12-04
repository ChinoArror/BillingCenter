CREATE TABLE stripe_events (
    account TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('test', 'live')),
    event_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    stripe_object_id TEXT,
    api_version TEXT,
    provider_created_at INTEGER NOT NULL,
    received_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'processed', 'failed')),
    PRIMARY KEY (account, mode, event_id)
);

CREATE INDEX stripe_events_pending
ON stripe_events (account, mode, status, received_at);
