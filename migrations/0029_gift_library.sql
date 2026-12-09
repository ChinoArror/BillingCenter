-- Phase 1 step 1: saved gifts ("what to give", versioned) and multi-recipient sends. Every delivery remains an
-- admin_gifts row handled by the existing engine; these tables record which saved gift and which send it came from.
CREATE TABLE gift_templates (
  template_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  current_version INTEGER NOT NULL CHECK (current_version >= 1),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','archived')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
-- Contents may give an expiry as a date (expires_at) or as days after delivery (expires_in_days), resolved when given.
CREATE TABLE gift_template_versions (
  template_id TEXT NOT NULL REFERENCES gift_templates(template_id),
  version INTEGER NOT NULL CHECK (version >= 1),
  components_json TEXT NOT NULL CHECK (json_valid(components_json)),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (template_id, version)
);
CREATE TABLE gift_sends (
  send_id TEXT PRIMARY KEY,
  send_key TEXT NOT NULL UNIQUE,
  template_id TEXT,
  template_version INTEGER,
  operator TEXT NOT NULL,
  reason TEXT NOT NULL,
  recipient_count INTEGER NOT NULL CHECK (recipient_count BETWEEN 1 AND 100),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
ALTER TABLE admin_gifts ADD COLUMN template_id TEXT;
ALTER TABLE admin_gifts ADD COLUMN template_version INTEGER;
ALTER TABLE admin_gifts ADD COLUMN send_id TEXT;
CREATE INDEX admin_gifts_send ON admin_gifts(send_id);
