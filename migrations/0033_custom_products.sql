-- Phase 1 step 5: custom products. A custom product (products.kind = 'gift_bundle') sells a saved gift instead of App
-- access. Its orders reference Billing's own system App ('billing', free, never sold or granted), so the orders table
-- keeps its constraints and needs no rebuild; each order records the saved gift and the version it was bought with.
INSERT INTO registered_apps (app_id, registry_version, access_model, status) VALUES ('billing', 0, 'free', 'active')
  ON CONFLICT(app_id) DO NOTHING;
ALTER TABLE orders ADD COLUMN gift_template_id TEXT;
ALTER TABLE orders ADD COLUMN gift_template_version INTEGER;

-- What a custom product gives (a saved gift) and how its price handles tax.
CREATE TABLE custom_products (
  product_id TEXT PRIMARY KEY REFERENCES products(product_id),
  gift_template_id TEXT NOT NULL REFERENCES gift_templates(template_id),
  tax_behavior TEXT NOT NULL DEFAULT 'unspecified' CHECK (tax_behavior IN ('unspecified','inclusive','exclusive')),
  -- A price being set up on Stripe (kept until it is confirmed, so a retry reuses the same request).
  pending_amount INTEGER CHECK (pending_amount IS NULL OR pending_amount > 0),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
