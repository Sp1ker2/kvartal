-- Every order went through two rows, 'escrow' and 'revenue', and all payments
-- waited for each other there. Now each of the two accounts has 16 parts. An
-- order remembers its part: money leaves the account that it came to. Orders
-- that were paid before stay with the old account.
INSERT INTO accounts (id)
SELECT format('%s:%s', name, lpad(part::text, 2, '0')) FROM unnest(ARRAY['escrow', 'revenue']) AS name, generate_series(0, 15) AS part;

ALTER TABLE payments ADD COLUMN held_in TEXT NOT NULL DEFAULT 'escrow' REFERENCES accounts(id);
