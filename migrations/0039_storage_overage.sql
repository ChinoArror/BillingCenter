-- Phase 5: storage over the limit. When a person's stored data is above their capacity (a storage plan, pack or gift
-- ended, or a refund), uploads pause (downloads and deletions keep working), they are told by email and in Billing,
-- reminded before the deadline, and after 30 days the data above the limit is removed: Billing asks each App to delete
-- chosen files (in the order the owner sets) until the account is back under the limit; the App deletes them and
-- releases the allocation. Administrators can extend a deadline. Removal stays off until the owner chooses the order.
-- Additive only.
CREATE TABLE storage_overages (
  user_uuid TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('over', 'removing', 'resolved')),
  started_at INTEGER NOT NULL,
  deadline_at INTEGER NOT NULL,
  used_bytes INTEGER NOT NULL,
  limit_bytes INTEGER NOT NULL,
  notices_sent INTEGER NOT NULL DEFAULT 0,   -- 1 = start, 2 = 7-day reminder, 3 = 1-day reminder
  extended_by TEXT,
  extend_reason TEXT,
  resolved_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX storage_overages_state ON storage_overages(state, deadline_at);
CREATE TABLE storage_removal_requests (
  user_uuid TEXT NOT NULL,
  app_id TEXT NOT NULL,
  object_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('requested', 'done', 'cancelled')),
  requested_at INTEGER NOT NULL,
  done_at INTEGER,
  PRIMARY KEY (user_uuid, app_id, object_id, generation)
);
CREATE INDEX storage_removal_requests_open ON storage_removal_requests(state, user_uuid, app_id);
CREATE TABLE storage_overage_settings (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  deletion_order TEXT CHECK (deletion_order IS NULL OR deletion_order IN ('newest', 'oldest', 'largest')),
  grace_days INTEGER NOT NULL DEFAULT 30 CHECK (grace_days BETWEEN 1 AND 365),
  updated_by TEXT,
  updated_at INTEGER
);
INSERT INTO storage_overage_settings (singleton) VALUES (1);
