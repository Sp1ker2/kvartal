// Package payments moves money between accounts of a double-entry ledger.
//
// Every operation is idempotent by order id: the caller may repeat it any
// number of times after a timeout, and the money moves at most once.
package payments

import (
	"cmp"
	"context"
	"embed"
	"errors"
	"fmt"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/*.sql
var Migrations embed.FS

type Status string

const (
	Captured  Status = "captured"  // money is held in escrow
	Declined  Status = "declined"  // not enough money
	Cancelled Status = "cancelled" // cancelled before any money moved
	Refunded  Status = "refunded"
	Settled   Status = "settled" // paid out to the shop
)

var (
	ErrMismatch = errors.New("order is already paid with other parameters")
	ErrSettled  = errors.New("money is already paid out to the shop")
	ErrNotHeld  = errors.New("no money is held for this order")
)

const (
	world   = "world"
	escrow  = "escrow"
	revenue = "revenue"
	parts   = 16   // of escrow and of revenue, see 002_parts.sql
	feeBps  = 1000 // commission, 10%
)

// part spreads orders over the parts of a busy account, so that payments of
// different orders do not wait for each other. The id is random, any byte will do.
func part(account string, order uuid.UUID) string {
	return fmt.Sprintf("%s:%02d", account, order[len(order)-1]%parts)
}

func customerAccount(id uuid.UUID) string { return "customer:" + id.String() }
func shopAccount(id int64) string         { return fmt.Sprintf("shop:%d", id) }

type Charge struct {
	OrderID    uuid.UUID `json:"orderId"`
	CustomerID uuid.UUID `json:"customerId"`
	ShopID     int64     `json:"shopId"`
	Amount     int64     `json:"amount"`
}

type Service struct{ db *pgxpool.Pool }

func New(db *pgxpool.Pool) *Service { return &Service{db} }

// Capture takes money from the customer into escrow. A decline is a normal
// result, not an error, and it is final for this order.
func (s *Service) Capture(ctx context.Context, c Charge) (Status, error) {
	status := Captured
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// The insert is the lock: a concurrent copy of this request waits here
		// for our commit and then takes the "already exists" branch.
		tag, err := tx.Exec(ctx, `INSERT INTO payments (order_id, customer_id, shop_id, amount, status, held_in)
			VALUES ($1, $2, $3, $4, 'captured', $5) ON CONFLICT DO NOTHING`, c.OrderID, c.CustomerID, c.ShopID, c.Amount, part(escrow, c.OrderID))
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			var same bool
			err := tx.QueryRow(ctx, `SELECT status, status = 'cancelled' OR (customer_id = $2 AND shop_id = $3 AND amount = $4)
				FROM payments WHERE order_id = $1`, c.OrderID, c.CustomerID, c.ShopID, c.Amount).Scan(&status, &same)
			if err == nil && !same {
				err = ErrMismatch
			}
			return err
		}

		var balance int64
		err = tx.QueryRow(ctx, `SELECT balance FROM accounts WHERE id = $1 FOR UPDATE`, customerAccount(c.CustomerID)).Scan(&balance)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if balance < c.Amount {
			status = Declined
			return setStatus(ctx, tx, c.OrderID, status)
		}
		return transfer(ctx, tx, c.OrderID.String(), "capture",
			entry{customerAccount(c.CustomerID), -c.Amount}, entry{part(escrow, c.OrderID), c.Amount})
	})
	return status, err
}

// Cancel guarantees that the customer is not charged for the order, whatever
// happened before. If the payment has not arrived yet, it leaves a tombstone,
// so a delayed Capture that comes later takes nothing.
func (s *Service) Cancel(ctx context.Context, orderID uuid.UUID) (Status, error) {
	status := Cancelled
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `INSERT INTO payments (order_id, status) VALUES ($1, 'cancelled') ON CONFLICT DO NOTHING`, orderID)
		if err != nil || tag.RowsAffected() == 1 {
			return err
		}
		c, heldIn, current, err := lock(ctx, tx, orderID)
		if err != nil {
			return err
		}
		status = current
		switch current {
		case Settled:
			return ErrSettled
		case Captured:
			status = Refunded
			if err := setStatus(ctx, tx, orderID, status); err != nil {
				return err
			}
			return transfer(ctx, tx, orderID.String(), "refund",
				entry{heldIn, -c.Amount}, entry{customerAccount(c.CustomerID), c.Amount})
		}
		return nil // nothing was taken, or it is already returned
	})
	return status, err
}

// Settle pays the shop after delivery and keeps the commission.
func (s *Service) Settle(ctx context.Context, orderID uuid.UUID) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		c, heldIn, status, err := lock(ctx, tx, orderID)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotHeld
		}
		if err != nil || status == Settled {
			return err
		}
		if status != Captured {
			return ErrNotHeld
		}
		if err := setStatus(ctx, tx, orderID, Settled); err != nil {
			return err
		}
		fee, share := split(c.Amount)
		return transfer(ctx, tx, orderID.String(), "settle",
			entry{heldIn, -c.Amount}, entry{shopAccount(c.ShopID), share}, entry{part(revenue, orderID), fee})
	})
}

// split rounds the commission down: the odd kopeck goes to the shop and the
// parts always add up to the whole.
func split(amount int64) (fee, share int64) {
	fee = amount / 10000 * feeBps
	fee += amount % 10000 * feeBps / 10000
	return fee, amount - fee
}

// TopUp adds demo money to a customer. The reference makes it repeatable.
func (s *Service) TopUp(ctx context.Context, customerID uuid.UUID, reference string, amount int64) (balance int64, err error) {
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// Serializes repeats of the same top-up.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, reference); err != nil {
			return err
		}
		var done bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM transfers WHERE reference = $1 AND kind = 'topup')`, reference).Scan(&done); err != nil {
			return err
		}
		if !done {
			if err := transfer(ctx, tx, reference, "topup", entry{world, -amount}, entry{customerAccount(customerID), amount}); err != nil {
				return err
			}
		}
		balance, err = balanceOf(ctx, tx, customerAccount(customerID))
		return err
	})
	return balance, err
}

func (s *Service) Balance(ctx context.Context, customerID uuid.UUID) (int64, error) {
	return balanceOf(ctx, s.db, customerAccount(customerID))
}

type querier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func balanceOf(ctx context.Context, q querier, account string) (balance int64, err error) {
	err = q.QueryRow(ctx, `SELECT balance FROM accounts WHERE id = $1`, account).Scan(&balance)
	if errors.Is(err, pgx.ErrNoRows) {
		err = nil
	}
	return balance, err
}

func lock(ctx context.Context, tx pgx.Tx, orderID uuid.UUID) (c Charge, heldIn string, status Status, err error) {
	c.OrderID = orderID
	var customer *uuid.UUID
	var shop, amount *int64
	err = tx.QueryRow(ctx, `SELECT customer_id, shop_id, amount, held_in, status FROM payments WHERE order_id = $1 FOR UPDATE`, orderID).
		Scan(&customer, &shop, &amount, &heldIn, &status)
	if err == nil && customer != nil { // nil only for a tombstone
		c.CustomerID, c.ShopID, c.Amount = *customer, *shop, *amount
	}
	return c, heldIn, status, err
}

func setStatus(ctx context.Context, tx pgx.Tx, orderID uuid.UUID, status Status) error {
	_, err := tx.Exec(ctx, `UPDATE payments SET status = $2, updated_at = now() WHERE order_id = $1`, orderID, status)
	return err
}

type entry struct {
	account string
	amount  int64
}

// transfer writes the entries and updates balances. Accounts are always locked
// in the same order, otherwise two opposite transfers could deadlock.
func transfer(ctx context.Context, tx pgx.Tx, reference, kind string, entries ...entry) error {
	var id int64
	if err := tx.QueryRow(ctx, `INSERT INTO transfers (reference, kind) VALUES ($1, $2) RETURNING id`, reference, kind).Scan(&id); err != nil {
		return err
	}
	slices.SortFunc(entries, func(a, b entry) int { return cmp.Compare(a.account, b.account) })
	for _, e := range entries {
		if e.amount == 0 {
			continue // the commission of a tiny order rounds to nothing
		}
		if _, err := tx.Exec(ctx, `INSERT INTO accounts (id) VALUES ($1) ON CONFLICT DO NOTHING`, e.account); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE accounts SET balance = balance + $2 WHERE id = $1`, e.account, e.amount); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO entries (transfer_id, account_id, amount) VALUES ($1, $2, $3)`, id, e.account, e.amount); err != nil {
			return err
		}
	}
	return nil
}

// Audit is the proof shown to people: it recomputes everything from entries.
type Audit struct {
	OK             bool  `json:"ok"`
	TotalBalance   int64 `json:"totalBalance"`   // must be 0
	WrongBalances  int64 `json:"wrongBalances"`  // accounts that differ from their entries
	Escrow         int64 `json:"escrow"`         // held for orders on the way
	EscrowExpected int64 `json:"escrowExpected"` // sum of captured payments
	Settled        int64 `json:"settled"`        // orders whose shops are paid
	Revenue        int64 `json:"revenue"`
	Transfers      int64 `json:"transfers"`
}

func (s *Service) Audit(ctx context.Context) (a Audit, err error) {
	// One statement sees one snapshot, so running payments do not disturb it.
	err = s.db.QueryRow(ctx, `
		WITH sums AS (SELECT account_id, sum(amount) AS total FROM entries GROUP BY 1)
		SELECT (SELECT sum(balance)::bigint FROM accounts),
		       (SELECT count(*) FROM accounts a LEFT JOIN sums s ON s.account_id = a.id WHERE a.balance <> coalesce(s.total, 0)),
		       (SELECT sum(balance)::bigint FROM accounts WHERE id = 'escrow' OR id LIKE 'escrow:%'),
		       (SELECT coalesce(sum(amount), 0)::bigint FROM payments WHERE status = 'captured'),
		       (SELECT coalesce(sum(amount), 0)::bigint FROM payments WHERE status = 'settled'),
		       (SELECT sum(balance)::bigint FROM accounts WHERE id = 'revenue' OR id LIKE 'revenue:%'),
		       (SELECT count(*) FROM transfers)`).
		Scan(&a.TotalBalance, &a.WrongBalances, &a.Escrow, &a.EscrowExpected, &a.Settled, &a.Revenue, &a.Transfers)
	a.OK = err == nil && a.TotalBalance == 0 && a.WrongBalances == 0 && a.Escrow == a.EscrowExpected
	return a, err
}
