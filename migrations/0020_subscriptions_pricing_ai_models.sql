-- V2.4 owner decisions (2026-12-06): default lifetime price HKD 200, per-App lifetime price overrides,
-- sale control, per-App subscription offerings, and administrator-managed AI model aliases.
-- Additive only: no existing row is rewritten except the one-time default price seed, which is
-- inserted only when no default price exists yet.

-- 1. Default lifetime price confirmed by the owner (HKD 200.00 = 20000 minor units, one-time).
INSERT INTO default_lifetime_prices (version,currency,unit_amount,tax_behavior,created_by,reason)
SELECT 1,'hkd',20000,'unspecified','owner-decision','Owner-confirmed initial default lifetime price (HKD 200 per App)'
WHERE NOT EXISTS (SELECT 1 FROM default_lifetime_prices);

-- Per-App lifetime price overrides, versioned. unit_amount NULL clears the override (back to the default).
CREATE TABLE app_lifetime_price_overrides (
    app_id TEXT NOT NULL REFERENCES registered_apps(app_id),
    version INTEGER NOT NULL CHECK (version >= 1),
    currency TEXT CHECK (currency IS NULL OR currency GLOB '[a-z][a-z][a-z]'),
    unit_amount INTEGER CHECK (unit_amount IS NULL OR (unit_amount > 0 AND unit_amount <= 100000000)),
    tax_behavior TEXT CHECK (tax_behavior IS NULL OR tax_behavior IN ('unspecified','inclusive','exclusive')),
    created_by TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    CHECK ((unit_amount IS NULL) = (currency IS NULL) AND (unit_amount IS NULL) = (tax_behavior IS NULL)),
    PRIMARY KEY (app_id, version)
);

-- Which pricing decision produced a price row ('default:v1', 'override:notes:v2', 'plan:<id>:month:v1').
ALTER TABLE prices ADD COLUMN pricing_ref TEXT;
-- Admin-controlled public availability. Hidden products are not listed and cannot start Checkout.
ALTER TABLE products ADD COLUMN sale_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sale_enabled IN (0,1));
-- Subscription orders reuse the order ledger; lifetime remains the default kind.
ALTER TABLE orders ADD COLUMN order_kind TEXT NOT NULL DEFAULT 'lifetime' CHECK (order_kind IN ('lifetime','subscription'));
ALTER TABLE orders ADD COLUMN plan_id TEXT;
ALTER TABLE orders ADD COLUMN stripe_subscription_id TEXT;

-- 2. Subscription offerings configured per App in AdminDash.
CREATE TABLE subscription_plans (
    plan_id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES registered_apps(app_id),
    plan_code TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL CHECK (version >= 1),
    state TEXT NOT NULL CHECK (state IN ('draft','active','disabled','retired')),
    -- Entitlement rules: grace period after a paid period ends, and optional AI plan tier label.
    grace_days INTEGER NOT NULL DEFAULT 3 CHECK (grace_days BETWEEN 0 AND 30),
    entitlement_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(entitlement_json)),
    -- Policies: cancellation at period end only (Portal), one active subscription per App and user.
    policy_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(policy_json)),
    product_id TEXT REFERENCES products(product_id),
    position INTEGER NOT NULL DEFAULT 0,
    -- Stripe projection state: synced, pending (retry), configuration_required, reconciliation_required.
    sync_state TEXT NOT NULL DEFAULT 'not_synced',
    sync_error TEXT,
    sync_dispatched_at INTEGER,
    created_by TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    UNIQUE (app_id, plan_code)
);

-- Price decisions per plan and interval, versioned; a change creates a new version and never edits history.
CREATE TABLE subscription_plan_prices (
    plan_id TEXT NOT NULL REFERENCES subscription_plans(plan_id),
    interval TEXT NOT NULL CHECK (interval IN ('month','year')),
    version INTEGER NOT NULL CHECK (version >= 1),
    currency TEXT NOT NULL CHECK (currency GLOB '[a-z][a-z][a-z]'),
    unit_amount INTEGER NOT NULL CHECK (unit_amount > 0 AND unit_amount <= 100000000),
    tax_behavior TEXT NOT NULL CHECK (tax_behavior IN ('unspecified','inclusive','exclusive')),
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    created_by TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (plan_id, interval, version)
);

CREATE TABLE subscription_plan_audit (
    plan_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
    recorded_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX subscription_plan_audit_plan ON subscription_plan_audit(plan_id, recorded_at);

-- Stripe subscriptions mirrored from verified provider reads (never from client input).
CREATE TABLE subscriptions (
    stripe_account TEXT NOT NULL,
    stripe_mode TEXT NOT NULL CHECK (stripe_mode IN ('live','test')),
    stripe_subscription_id TEXT NOT NULL,
    order_id TEXT NOT NULL REFERENCES orders(order_id),
    user_uuid TEXT NOT NULL,
    app_id TEXT NOT NULL REFERENCES registered_apps(app_id),
    plan_id TEXT NOT NULL REFERENCES subscription_plans(plan_id),
    stripe_customer_id TEXT NOT NULL,
    stripe_price_id TEXT NOT NULL,
    status TEXT NOT NULL,
    current_period_end INTEGER,
    cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0,1)),
    provider_updated_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (stripe_account, stripe_mode, stripe_subscription_id)
);
CREATE INDEX subscriptions_user ON subscriptions(user_uuid, app_id, status);

-- One grant per paid invoice line; the entitlement row id is derived from the line id.
CREATE TABLE subscription_invoice_grants (
    stripe_account TEXT NOT NULL,
    stripe_mode TEXT NOT NULL,
    invoice_line_id TEXT NOT NULL,
    stripe_invoice_id TEXT NOT NULL,
    stripe_subscription_id TEXT NOT NULL,
    entitlement_id TEXT NOT NULL,
    period_start INTEGER NOT NULL,
    period_end INTEGER NOT NULL,
    amount_paid INTEGER NOT NULL,
    currency TEXT NOT NULL,
    granted_at INTEGER NOT NULL,
    PRIMARY KEY (stripe_account, stripe_mode, invoice_line_id)
);

-- 3. AI model aliases managed in AdminDash (no redeploy needed for mapping changes).
ALTER TABLE ai_models ADD COLUMN usage_weight INTEGER NOT NULL DEFAULT 100 CHECK (usage_weight BETWEEN 1 AND 100000);
ALTER TABLE ai_models ADD COLUMN app_ids_json TEXT CHECK (app_ids_json IS NULL OR json_valid(app_ids_json));
ALTER TABLE ai_models ADD COLUMN plan_ids_json TEXT CHECK (plan_ids_json IS NULL OR json_valid(plan_ids_json));
ALTER TABLE ai_models ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_models ADD COLUMN updated_by TEXT;
ALTER TABLE ai_models ADD COLUMN updated_at INTEGER;
-- Cost estimate inputs are entered by the administrator (micro-units of the platform currency per 1M tokens).
ALTER TABLE ai_models ADD COLUMN input_cost_per_mtok INTEGER CHECK (input_cost_per_mtok IS NULL OR input_cost_per_mtok >= 0);
ALTER TABLE ai_models ADD COLUMN output_cost_per_mtok INTEGER CHECK (output_cost_per_mtok IS NULL OR output_cost_per_mtok >= 0);

-- Provider limits are shared by every alias that points at the same project + upstream model.
ALTER TABLE ai_provider_limits ADD COLUMN concurrency INTEGER NOT NULL DEFAULT 4 CHECK (concurrency BETWEEN 1 AND 1000);
ALTER TABLE ai_provider_limits ADD COLUMN daily_token_cap INTEGER CHECK (daily_token_cap IS NULL OR daily_token_cap > 0);
ALTER TABLE ai_provider_limits ADD COLUMN daily_cost_cap INTEGER CHECK (daily_cost_cap IS NULL OR daily_cost_cap > 0);
ALTER TABLE ai_provider_limits ADD COLUMN updated_by TEXT;
ALTER TABLE ai_provider_limits ADD COLUMN updated_at INTEGER;

CREATE TABLE ai_model_audit (
    model_code TEXT NOT NULL,
    version INTEGER NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
    reason TEXT NOT NULL,
    recorded_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- Last provider connectivity check (no credentials stored).
CREATE TABLE ai_provider_checks (
    project_code TEXT PRIMARY KEY,
    checked_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pass','fail','unknown')),
    models_json TEXT NOT NULL CHECK (json_valid(models_json)),
    detail TEXT
);
