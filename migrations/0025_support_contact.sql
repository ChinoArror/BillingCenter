-- How people reach the administrator when an account or App access is on hold. Shown by Auth Center on sign-in and
-- access pages; edited (with a preview) by the Owner in Billing.
CREATE TABLE support_contact (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    heading TEXT NOT NULL,
    message TEXT NOT NULL,
    email TEXT,
    url TEXT,
    hours TEXT,
    version INTEGER NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
