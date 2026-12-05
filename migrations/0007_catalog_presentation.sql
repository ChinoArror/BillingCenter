CREATE TABLE billing_admin_roles (
    user_uuid TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('catalog:write', 'payments:refund')),
    granted_at INTEGER NOT NULL DEFAULT (unixepoch()),
    revoked_at INTEGER,
    PRIMARY KEY (user_uuid, scope)
);

CREATE TABLE catalog_presentations (
    product_id TEXT PRIMARY KEY REFERENCES products(product_id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    listing_visible INTEGER NOT NULL CHECK (listing_visible IN (0,1)),
    listing_position INTEGER NOT NULL,
    listing_json TEXT NOT NULL CHECK (json_valid(listing_json)),
    detail_visible INTEGER NOT NULL CHECK (detail_visible IN (0,1)),
    detail_json TEXT NOT NULL CHECK (json_valid(detail_json)),
    updated_by TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE catalog_presentation_audit (
    product_id TEXT NOT NULL REFERENCES products(product_id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    user_uuid TEXT NOT NULL,
    listing_json TEXT NOT NULL,
    detail_json TEXT NOT NULL,
    changed_at INTEGER NOT NULL,
    PRIMARY KEY (product_id, revision)
);

CREATE TRIGGER catalog_presentation_created AFTER INSERT ON catalog_presentations
BEGIN
    INSERT INTO catalog_presentation_audit VALUES (NEW.product_id,NEW.revision,NEW.updated_by,NEW.listing_json,NEW.detail_json,NEW.updated_at);
END;

CREATE TRIGGER catalog_presentation_changed AFTER UPDATE ON catalog_presentations
BEGIN
    INSERT INTO catalog_presentation_audit VALUES (NEW.product_id,NEW.revision,NEW.updated_by,NEW.listing_json,NEW.detail_json,NEW.updated_at);
END;
