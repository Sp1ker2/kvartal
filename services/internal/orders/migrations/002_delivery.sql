-- An order now lives until the shop is paid:
-- paid -> delivering -> delivered -> completed.
ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN
    ('awaiting_payment', 'paid', 'delivering', 'delivered', 'completed', 'cancelling', 'cancelled'));
ALTER TABLE orders ADD COLUMN address INT NOT NULL DEFAULT 0; -- house in city.json; 0 means self-pickup

DROP INDEX orders_due;
CREATE INDEX orders_due ON orders (next_attempt_at) WHERE status IN ('awaiting_payment', 'cancelling', 'delivered');
CREATE INDEX orders_customer ON orders (customer_id, created_at DESC);
CREATE INDEX orders_recent ON orders (created_at DESC);
