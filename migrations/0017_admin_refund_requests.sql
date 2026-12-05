CREATE TABLE admin_refund_requests (
  operation_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(order_id),
  actor TEXT NOT NULL,
  reason TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount>0),
  status TEXT NOT NULL CHECK(status IN ('dispatching','checking','confirmed','review')),
  stripe_refund_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  retry_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX one_unconfirmed_refund_per_order ON admin_refund_requests(order_id)
  WHERE status IN ('dispatching','checking','review');
CREATE INDEX admin_refund_retry ON admin_refund_requests(status,retry_at);
