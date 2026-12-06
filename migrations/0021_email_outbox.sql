-- V2.4 notification email outbox. Billing decides which notifications become emails (mandatory billing notices, or
-- the user's opt-in preferences); AuthCenter owns addresses, suppression and delivery. Additive only.
CREATE TABLE IF NOT EXISTS billing_email_outbox (
    notification_id TEXT PRIMARY KEY,
    user_uuid TEXT NOT NULL,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','queued','skipped','dead')),
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS billing_email_outbox_due ON billing_email_outbox(state, next_attempt_at);

CREATE TRIGGER IF NOT EXISTS billing_notifications_email_outbox AFTER INSERT ON billing_notifications
WHEN NEW.category = 'billing' OR EXISTS (
  SELECT 1 FROM billing_notification_preferences p WHERE p.user_uuid = NEW.user_uuid AND (
    (NEW.category IN ('usage','storage') AND p.email_usage = 1) OR (NEW.category = 'app_updates' AND p.email_app_updates = 1)))
BEGIN
  INSERT OR IGNORE INTO billing_email_outbox (notification_id, user_uuid, category, title, body, next_attempt_at, created_at, updated_at)
  VALUES (NEW.notification_id, NEW.user_uuid, NEW.category, NEW.title, NEW.body, unixepoch(), unixepoch(), unixepoch());
END;
