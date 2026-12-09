-- Phase 1 step 4: automatic gifts. A rule gives a saved gift when a trigger happens (an App purchase, a new account, a
-- subscription payment, a custom product purchase), up to a maximum number of deliveries, within optional dates; it can
-- be paused, resumed, adjusted or ended. Each trigger event delivers at most once per rule.
CREATE TABLE gift_rules (
  rule_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  template_id TEXT NOT NULL REFERENCES gift_templates(template_id),
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('app_purchase','registration','subscription','product_purchase')),
  trigger_target TEXT,
  subscription_mode TEXT CHECK (subscription_mode IS NULL OR subscription_mode IN ('first','every')),
  max_deliveries INTEGER NOT NULL CHECK (max_deliveries BETWEEN 1 AND 1000000),
  delivered INTEGER NOT NULL DEFAULT 0 CHECK (delivered >= 0),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused','ended')),
  starts_at INTEGER,
  ends_at INTEGER,
  created_by TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX gift_rules_trigger ON gift_rules(trigger_kind, state);
CREATE TABLE gift_rule_deliveries (
  rule_id TEXT NOT NULL REFERENCES gift_rules(rule_id),
  event_key TEXT NOT NULL,
  user_uuid TEXT NOT NULL,
  gift_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (rule_id, event_key)
);
CREATE INDEX gift_rule_deliveries_pending ON gift_rule_deliveries(gift_id, created_at);
-- Trigger events are recorded in the same write as what caused them (a paid order, a paid invoice) or when AuthCenter
-- reports a new account, then processed right away and by the scheduled run.
CREATE TABLE gift_trigger_events (
  event_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('app_purchase','registration','subscription','product_purchase')),
  target TEXT,
  user_uuid TEXT NOT NULL,
  order_id TEXT,
  first_payment INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  processed_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX gift_trigger_events_due ON gift_trigger_events(processed_at, created_at);
