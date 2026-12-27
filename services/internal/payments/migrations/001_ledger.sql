-- Double-entry ledger. All money is in kopecks. Money never appears or
-- disappears: every transfer moves it between accounts and sums to zero.
CREATE TABLE accounts (
    id             TEXT PRIMARY KEY,
    balance        BIGINT NOT NULL DEFAULT 0,
    allow_negative BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT no_overdraft CHECK (allow_negative OR balance >= 0)
);
INSERT INTO accounts (id, allow_negative) VALUES
    ('world', true),    -- everything outside the system; mirrors top-ups
    ('escrow', false),  -- paid by customers, not yet earned by shops
    ('revenue', false); -- our commission

CREATE TABLE payments (
    order_id    UUID PRIMARY KEY, -- also the idempotency key
    customer_id UUID,
    shop_id     BIGINT,
    amount      BIGINT CHECK (amount > 0),
    status      TEXT NOT NULL CHECK (status IN ('captured', 'declined', 'cancelled', 'refunded', 'settled')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- 'cancelled' may be a tombstone for a payment that has not arrived yet.
    CHECK (status = 'cancelled' OR (customer_id IS NOT NULL AND shop_id IS NOT NULL AND amount IS NOT NULL))
);

CREATE TABLE transfers (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    reference  TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('topup', 'capture', 'refund', 'settle')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (reference, kind) -- the last line of defence against double charging
);

CREATE TABLE entries (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    transfer_id BIGINT NOT NULL REFERENCES transfers(id),
    account_id  TEXT NOT NULL REFERENCES accounts(id),
    amount      BIGINT NOT NULL CHECK (amount <> 0)
);
CREATE INDEX entries_transfer ON entries (transfer_id);
CREATE INDEX entries_account ON entries (account_id);

-- The rules live in the database, so a bug in the code cannot break them.
CREATE FUNCTION check_transfer_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT coalesce(sum(amount), 0) FROM entries WHERE transfer_id = NEW.transfer_id) <> 0 THEN
        RAISE EXCEPTION 'transfer % is not balanced', NEW.transfer_id USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER transfer_balanced AFTER INSERT ON entries
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_transfer_balanced();

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER entries_immutable BEFORE UPDATE OR DELETE ON entries
    FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER transfers_immutable BEFORE UPDATE OR DELETE ON transfers
    FOR EACH ROW EXECUTE FUNCTION forbid_change();
