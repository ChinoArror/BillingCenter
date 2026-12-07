-- Provider cost currency. Alias token prices (input_cost_per_mtok, output_cost_per_mtok) and provider daily cost caps
-- are stored as integers in micro-units (1/1,000,000) of this currency, as described in 0020. Until an owner sets
-- the currency, existing cost values are shown as "unit not confirmed" and new cost values are refused.
-- Additive only.
CREATE TABLE ai_cost_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    updated_by TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
