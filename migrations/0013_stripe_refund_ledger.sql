ALTER TABLE orders ADD COLUMN stripe_payment_intent_id TEXT;
CREATE UNIQUE INDEX orders_stripe_payment_intent ON orders(stripe_account, stripe_mode, stripe_payment_intent_id)
WHERE stripe_payment_intent_id IS NOT NULL;

CREATE TABLE stripe_refunds (
    stripe_account TEXT NOT NULL,
    stripe_mode TEXT NOT NULL CHECK (stripe_mode IN ('live','test')),
    refund_id TEXT NOT NULL,
    order_id TEXT NOT NULL REFERENCES orders(order_id),
    stripe_charge_id TEXT NOT NULL,
    stripe_payment_intent_id TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    currency TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','requires_action','succeeded','failed','canceled')),
    reason TEXT,
    observed_at INTEGER NOT NULL,
    PRIMARY KEY (stripe_account, stripe_mode, refund_id)
);
CREATE INDEX stripe_refunds_order_status ON stripe_refunds(order_id,status);

CREATE TRIGGER stripe_refunds_cap_after_insert AFTER INSERT ON stripe_refunds
WHEN NEW.status='succeeded' AND (SELECT SUM(amount) FROM stripe_refunds WHERE order_id=NEW.order_id AND status='succeeded')
    > (SELECT unit_amount * quantity FROM orders WHERE order_id=NEW.order_id)
BEGIN
    SELECT RAISE(ABORT,'Refund total exceeds original order');
END;

CREATE TRIGGER stripe_refunds_cap_after_update AFTER UPDATE OF status ON stripe_refunds
WHEN NEW.status='succeeded' AND (SELECT SUM(amount) FROM stripe_refunds WHERE order_id=NEW.order_id AND status='succeeded')
    > (SELECT unit_amount * quantity FROM orders WHERE order_id=NEW.order_id)
BEGIN
    SELECT RAISE(ABORT,'Refund total exceeds original order');
END;
