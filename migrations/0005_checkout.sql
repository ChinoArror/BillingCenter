CREATE TABLE billing_accounts (
    id TEXT PRIMARY KEY,
    stripe_account TEXT NOT NULL,
    stripe_mode TEXT NOT NULL CHECK (stripe_mode IN ('live','test')),
    user_uuid TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('dispatching','unknown','confirmed')),
    stripe_customer_id TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE (stripe_account, stripe_mode, user_uuid),
    UNIQUE (stripe_account, stripe_mode, stripe_customer_id)
);

CREATE TABLE orders (
    order_id TEXT PRIMARY KEY,
    stripe_account TEXT NOT NULL,
    stripe_mode TEXT NOT NULL CHECK (stripe_mode IN ('live','test')),
    user_uuid TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    request_fingerprint TEXT NOT NULL,
    product_id TEXT NOT NULL REFERENCES products(product_id),
    product_generation INTEGER NOT NULL,
    price_code TEXT NOT NULL,
    price_version INTEGER NOT NULL,
    stripe_price_id TEXT NOT NULL,
    app_id TEXT NOT NULL REFERENCES registered_apps(app_id),
    quantity INTEGER NOT NULL CHECK (quantity = 1),
    currency TEXT NOT NULL,
    unit_amount INTEGER NOT NULL CHECK (unit_amount > 0),
    checkout_state TEXT NOT NULL CHECK (checkout_state IN ('pending','dispatching','unknown','open','held','complete','expired')),
    payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid','failed')),
    fulfillment_status TEXT NOT NULL DEFAULT 'pending' CHECK (fulfillment_status IN ('pending','fulfilled','manual_review')),
    stripe_customer_id TEXT,
    stripe_session_id TEXT,
    checkout_url TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (stripe_account, stripe_mode, user_uuid, operation_id),
    UNIQUE (stripe_account, stripe_mode, stripe_session_id)
);
CREATE INDEX orders_user ON orders(user_uuid, stripe_account, stripe_mode, created_at DESC);
CREATE INDEX orders_checkout_pending ON orders(checkout_state, updated_at);
CREATE UNIQUE INDEX orders_single_unsettled_lifetime ON orders(stripe_account, stripe_mode, user_uuid, app_id)
WHERE payment_status <> 'failed' AND fulfillment_status <> 'fulfilled' AND checkout_state <> 'expired';

ALTER TABLE stripe_events ADD COLUMN lease_id TEXT;
ALTER TABLE stripe_events ADD COLUMN lease_until INTEGER;
ALTER TABLE stripe_events ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stripe_events ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0;
