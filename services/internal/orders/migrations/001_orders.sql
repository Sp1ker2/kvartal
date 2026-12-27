CREATE TABLE shops (
    id   BIGINT PRIMARY KEY,
    name TEXT NOT NULL
);

CREATE TABLE products (
    id       BIGINT PRIMARY KEY,
    shop_id  BIGINT NOT NULL REFERENCES shops(id),
    name     TEXT NOT NULL,
    price    BIGINT NOT NULL CHECK (price > 0), -- kopecks
    received BIGINT NOT NULL,                   -- ever delivered to the shop
    on_hand  BIGINT NOT NULL,                   -- on the shelf now
    reserved BIGINT NOT NULL DEFAULT 0,         -- on the shelf, but promised
    -- Overselling is impossible even if the code is wrong.
    CONSTRAINT no_oversell CHECK (reserved >= 0 AND reserved <= on_hand AND on_hand <= received)
);
CREATE INDEX products_shop ON products (shop_id);

CREATE TABLE orders (
    id              UUID PRIMARY KEY,
    customer_id     UUID NOT NULL,
    shop_id         BIGINT NOT NULL REFERENCES shops(id),
    total           BIGINT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('awaiting_payment', 'paid', 'cancelling', 'cancelled')),
    reason          TEXT NOT NULL DEFAULT '',
    stock           TEXT NOT NULL DEFAULT 'reserved' CHECK (stock IN ('reserved', 'sold', 'returned')),
    version         INT NOT NULL DEFAULT 1, -- grows with every change; lets consumers drop stale events
    idempotency_key TEXT NOT NULL,
    request_hash    BYTEA NOT NULL,
    pay_until       TIMESTAMPTZ NOT NULL,
    attempts        INT NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (customer_id, idempotency_key)
);
-- The work queue of the saga: only unfinished orders are in the index.
CREATE INDEX orders_due ON orders (next_attempt_at) WHERE status IN ('awaiting_payment', 'cancelling');

CREATE TABLE order_items (
    order_id   UUID NOT NULL REFERENCES orders(id),
    product_id BIGINT NOT NULL REFERENCES products(id),
    name       TEXT NOT NULL,   -- name and price as they were when ordered
    price      BIGINT NOT NULL,
    quantity   BIGINT NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (order_id, product_id)
);

CREATE TABLE order_events (
    order_id UUID NOT NULL REFERENCES orders(id),
    version  INT NOT NULL,
    status   TEXT NOT NULL,
    reason   TEXT NOT NULL,
    at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (order_id, version)
);

-- Events are saved in the transaction of the change they describe and sent to
-- NATS afterwards: neither a lost event nor an event about nothing can happen.
CREATE TABLE outbox (
    id      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    subject TEXT NOT NULL,
    payload JSONB NOT NULL
);
