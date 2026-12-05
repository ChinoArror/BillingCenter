CREATE TABLE billing_platform_owner (
  user_uuid TEXT PRIMARY KEY CHECK (user_uuid='admin'),
  granted_at INTEGER NOT NULL DEFAULT (unixepoch()),
  revoked_at INTEGER
);

CREATE TABLE billing_role_audit (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  subject TEXT NOT NULL,
  scope TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('grant','revoke')),
  reason TEXT NOT NULL,
  recorded_at INTEGER NOT NULL DEFAULT(unixepoch())
);

CREATE TABLE billing_operator_notice_reads (
  user_uuid TEXT NOT NULL,
  notification_id TEXT NOT NULL,
  read_at INTEGER NOT NULL DEFAULT(unixepoch()),
  PRIMARY KEY(user_uuid,notification_id)
);
