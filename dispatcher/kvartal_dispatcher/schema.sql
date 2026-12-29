CREATE TABLE IF NOT EXISTS couriers (
    id        INT PRIMARY KEY,
    name      TEXT NOT NULL,
    node      INT NOT NULL,              -- the crossing the courier is at or is riding to
    x         REAL NOT NULL,
    y         REAL NOT NULL,
    last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
    lost      BOOLEAN NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS deliveries (
    order_id      UUID PRIMARY KEY,
    order_version INT NOT NULL,          -- drops events that arrive late or twice
    state         TEXT NOT NULL CHECK (state IN ('waiting', 'assigned', 'picked_up', 'delivered', 'cancelled')),
    pickup_node   INT NOT NULL,          -- the shop, or the place where a lost courier left the parcel
    house_node    INT NOT NULL,
    courier_id    INT REFERENCES couriers(id),
    epoch         INT NOT NULL DEFAULT 0, -- grows with every assignment: an old courier cannot act on a new one
    handovers     INT NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    delivered_at  TIMESTAMPTZ,
    CHECK ((state IN ('assigned', 'picked_up')) <= (courier_id IS NOT NULL))
);
-- A bag has three places and each holds one order, even if the code is wrong.
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS slot SMALLINT NOT NULL DEFAULT 1 CHECK (slot BETWEEN 1 AND 3);
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS joined BOOLEAN NOT NULL DEFAULT false; -- given to a courier who was already busy
DROP INDEX IF EXISTS one_order_per_courier;
CREATE UNIQUE INDEX IF NOT EXISTS one_order_per_slot ON deliveries (courier_id, slot) WHERE state IN ('assigned', 'picked_up');
CREATE INDEX IF NOT EXISTS deliveries_waiting ON deliveries (created_at) WHERE state = 'waiting';
CREATE INDEX IF NOT EXISTS deliveries_done ON deliveries (delivered_at) WHERE state = 'delivered';

CREATE TABLE IF NOT EXISTS closed_roads (
    edge_id INT PRIMARY KEY,
    until   TIMESTAMPTZ NOT NULL
);
