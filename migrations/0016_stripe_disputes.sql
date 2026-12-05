CREATE TABLE stripe_disputes (
    stripe_account TEXT NOT NULL,
    stripe_mode TEXT NOT NULL CHECK (stripe_mode IN ('live','test')),
    dispute_id TEXT NOT NULL,
    order_id TEXT NOT NULL REFERENCES orders(order_id),
    stripe_charge_id TEXT NOT NULL,
    stripe_payment_intent_id TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    currency TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT,
    evidence_due_at INTEGER,
    observed_at INTEGER NOT NULL,
    PRIMARY KEY (stripe_account,stripe_mode,dispute_id)
);

CREATE INDEX stripe_disputes_order ON stripe_disputes(order_id,observed_at DESC);
CREATE INDEX stripe_disputes_recent ON stripe_disputes(stripe_account,stripe_mode,observed_at DESC,dispute_id);
