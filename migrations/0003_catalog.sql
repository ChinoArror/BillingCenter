CREATE TABLE products (
    product_id TEXT PRIMARY KEY,
    app_id TEXT REFERENCES registered_apps(app_id),
    name TEXT NOT NULL,
    description TEXT,
    kind TEXT NOT NULL,
    generation INTEGER NOT NULL CHECK (generation >= 1),
    state TEXT NOT NULL CHECK (state IN ('draft','live','pending_retirement','retirement_executing','retirement_unknown','archived','deleted')),
    stripe_account TEXT,
    stripe_mode TEXT CHECK (stripe_mode IN ('test','live')),
    stripe_product_id TEXT,
    CHECK (state <> 'live' OR (stripe_account IS NOT NULL AND stripe_mode IS NOT NULL AND stripe_product_id IS NOT NULL)),
    UNIQUE (stripe_account, stripe_mode, stripe_product_id)
);

CREATE TABLE prices (
    price_code TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version >= 1),
    product_id TEXT NOT NULL REFERENCES products(product_id),
    product_generation INTEGER NOT NULL CHECK (product_generation >= 1),
    currency TEXT NOT NULL CHECK (currency GLOB '[a-z][a-z][a-z]'),
    unit_amount INTEGER NOT NULL CHECK (unit_amount >= 0 AND unit_amount <= 9007199254740991),
    billing_interval TEXT CHECK (billing_interval IN ('day','week','month','year')),
    stripe_account TEXT NOT NULL,
    stripe_mode TEXT NOT NULL CHECK (stripe_mode IN ('test','live')),
    stripe_price_id TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0,1)),
    PRIMARY KEY (price_code, version),
    UNIQUE (stripe_account, stripe_mode, stripe_price_id)
);

CREATE UNIQUE INDEX prices_active_code ON prices(price_code) WHERE active = 1;
CREATE INDEX prices_active_catalog ON prices(stripe_account, stripe_mode, product_id) WHERE active = 1;
