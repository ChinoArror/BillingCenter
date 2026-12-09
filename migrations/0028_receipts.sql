-- Purchase confirmations and receipts, sent from payment@billing.aryuki.com through AuthCenter's email pipeline.
-- One row per paid order ('order:<id>') or paid subscription invoice ('invoice:<id>'); created in the same batch that
-- records the payment, then delivered by drainReceipts (right after the Stripe event, and by the scheduled run).
CREATE TABLE billing_receipts (
  receipt_id TEXT PRIMARY KEY,
  user_uuid TEXT NOT NULL,
  order_kind TEXT NOT NULL CHECK (order_kind IN ('lifetime','subscription')),
  item TEXT NOT NULL,
  currency TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  paid_at INTEGER NOT NULL,
  reference TEXT NOT NULL,
  stripe_payment_intent TEXT,
  stripe_invoice TEXT,
  extra_email TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','queued','skipped','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX billing_receipts_due ON billing_receipts(state, next_attempt_at);
-- The account email last written to the Stripe customer (so Checkout shows it pre-filled); NULL = never synced.
ALTER TABLE billing_accounts ADD COLUMN customer_email TEXT;
