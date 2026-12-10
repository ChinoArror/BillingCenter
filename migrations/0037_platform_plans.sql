-- Phase 4 step 1: platform subscriptions. A subscription plan belongs to a group:
--   app      an App's own subscription (as before); one active per App and person; no AI allowance on new plans
--   ai       a platform AI tier (for example Pro, Max): carries the 5-hour and weekly allowance in US dollars; one active
--            AI tier per person
--   storage  a platform storage subscription: carries storage capacity (entitlement storage_bytes); one active per
--            person; it can coexist with an AI tier
-- Platform plans belong to Billing's system App ('billing'). Additive only; existing plans are 'app'.
ALTER TABLE subscription_plans ADD COLUMN plan_group TEXT NOT NULL DEFAULT 'app' CHECK (plan_group IN ('app', 'ai', 'storage'));
CREATE INDEX subscription_plans_group ON subscription_plans(plan_group, state);
