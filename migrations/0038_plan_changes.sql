-- Phase 4 step 2: changing between platform plans of the same group (for example Pro <-> Max), modelled on Claude's
-- subscription billing: an upgrade applies now and Stripe charges the pro-rated difference; a downgrade is scheduled
-- for the end of the paid period (no refund, no charge) and the person keeps the current plan until then. The 5-hour
-- and weekly windows keep running; only their limits change. Additive only.
ALTER TABLE subscriptions ADD COLUMN pending_plan_id TEXT;
ALTER TABLE subscriptions ADD COLUMN pending_price_id TEXT;
ALTER TABLE subscriptions ADD COLUMN pending_requested_at INTEGER;
CREATE INDEX subscriptions_pending_change ON subscriptions(pending_plan_id, current_period_end);
CREATE TABLE subscription_plan_changes (
  change_id TEXT PRIMARY KEY,
  stripe_subscription_id TEXT NOT NULL,
  user_uuid TEXT NOT NULL,
  from_plan_id TEXT NOT NULL,
  to_plan_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('upgrade', 'downgrade', 'cancel_downgrade')),
  state TEXT NOT NULL CHECK (state IN ('applied', 'scheduled', 'payment_required', 'failed', 'cancelled')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  applied_at INTEGER
);
CREATE INDEX subscription_plan_changes_subscription ON subscription_plan_changes(stripe_subscription_id, created_at);
