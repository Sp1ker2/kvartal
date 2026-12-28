package payments

import (
	"errors"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"kvartal/services/internal/pg"
	"kvartal/services/internal/pg/pgtest"
)

func setup(t *testing.T) *Service {
	t.Parallel()
	return New(pgtest.New(t, Migrations))
}

func customer(t *testing.T, s *Service, money int64) uuid.UUID {
	t.Helper()
	id := uuid.New()
	if _, err := s.TopUp(t.Context(), id, "topup-"+id.String(), money); err != nil {
		t.Fatal(err)
	}
	return id
}

func wantBalance(t *testing.T, s *Service, id uuid.UUID, want int64) {
	t.Helper()
	if got, err := s.Balance(t.Context(), id); err != nil || got != want {
		t.Errorf("balance = %d, %v, want %d", got, err, want)
	}
}

func wantAudit(t *testing.T, s *Service) {
	t.Helper()
	if a, err := s.Audit(t.Context()); err != nil || !a.OK {
		t.Errorf("audit failed: %+v, %v", a, err)
	}
}

func parallel(n int, fn func(i int)) {
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() { fn(i) })
	}
	wg.Wait()
}

func TestRepeatedCaptureTakesMoneyOnce(t *testing.T) {
	s := setup(t)
	buyer := customer(t, s, 1000)
	c := Charge{uuid.New(), buyer, 1, 300}
	parallel(20, func(int) {
		if st, err := s.Capture(t.Context(), c); err != nil || st != Captured {
			t.Errorf("capture: %s, %v", st, err)
		}
	})
	wantBalance(t, s, buyer, 700)
	c.Amount = 400
	if _, err := s.Capture(t.Context(), c); !errors.Is(err, ErrMismatch) {
		t.Errorf("other amount for the same order: %v", err)
	}
	wantAudit(t, s)
}

func TestConcurrentOrdersCannotOverdraw(t *testing.T) {
	s := setup(t)
	buyer := customer(t, s, 1000)
	var captured, declined atomic.Int32
	parallel(30, func(int) {
		switch st, err := s.Capture(t.Context(), Charge{uuid.New(), buyer, 1, 300}); {
		case err != nil:
			t.Error(err)
		case st == Captured:
			captured.Add(1)
		case st == Declined:
			declined.Add(1)
		}
	})
	if captured.Load() != 3 || declined.Load() != 27 {
		t.Errorf("captured %d, declined %d, want 3 and 27", captured.Load(), declined.Load())
	}
	wantBalance(t, s, buyer, 100)
	wantAudit(t, s)
}

func TestCancelBeforeCaptureWins(t *testing.T) {
	s := setup(t)
	buyer := customer(t, s, 1000)
	c := Charge{uuid.New(), buyer, 1, 300}
	if st, err := s.Cancel(t.Context(), c.OrderID); err != nil || st != Cancelled {
		t.Fatalf("cancel: %s, %v", st, err)
	}
	// The original request was stuck in the network and arrives only now.
	if st, err := s.Capture(t.Context(), c); err != nil || st != Cancelled {
		t.Errorf("late capture: %s, %v", st, err)
	}
	wantBalance(t, s, buyer, 1000)
	wantAudit(t, s)
}

func TestCaptureAndCancelRace(t *testing.T) {
	s := setup(t)
	buyer := customer(t, s, 100_000)
	parallel(40, func(int) {
		c := Charge{uuid.New(), buyer, 1, 1000}
		parallel(4, func(i int) {
			var err error
			if i%2 == 0 {
				_, err = s.Capture(t.Context(), c)
			} else {
				_, err = s.Cancel(t.Context(), c.OrderID)
			}
			if err != nil {
				t.Error(err)
			}
		})
	})
	wantBalance(t, s, buyer, 100_000)
	wantAudit(t, s)
}

func TestSettle(t *testing.T) {
	s := setup(t)
	buyer := customer(t, s, 1000)
	c := Charge{uuid.New(), buyer, 7, 999}
	if err := s.Settle(t.Context(), c.OrderID); !errors.Is(err, ErrNotHeld) {
		t.Errorf("settle before payment: %v", err)
	}
	if _, err := s.Capture(t.Context(), c); err != nil {
		t.Fatal(err)
	}
	parallel(5, func(int) {
		if err := s.Settle(t.Context(), c.OrderID); err != nil {
			t.Error(err)
		}
	})
	if got, _ := balanceOf(t.Context(), s.db, shopAccount(7)); got != 900 {
		t.Errorf("shop got %d, want 900", got)
	}
	if a, _ := s.Audit(t.Context()); a.Revenue != 99 || a.Escrow != 0 {
		t.Errorf("audit: %+v", a)
	}
	if _, err := s.Cancel(t.Context(), c.OrderID); !errors.Is(err, ErrSettled) {
		t.Errorf("refund after payout: %v", err)
	}
	wantAudit(t, s)
}

func TestSplitKeepsEveryKopeck(t *testing.T) {
	for _, amount := range []int64{1, 9, 10, 99, 12345, 1 << 62} {
		if fee, share := split(amount); fee+share != amount || fee < 0 || share < fee {
			t.Errorf("split(%d) = %d + %d", amount, fee, share)
		}
	}
}

// Random operations from many clients at once must never break the ledger.
func TestRandomOperations(t *testing.T) {
	s := setup(t)
	var buyers []uuid.UUID
	var orders []Charge
	for range 5 {
		buyers = append(buyers, customer(t, s, 20_000))
	}
	for i := range 60 {
		orders = append(orders, Charge{uuid.New(), buyers[i%5], int64(i%3 + 1), 1 + rand.Int64N(3000)})
	}
	parallel(12, func(int) {
		for range 50 {
			c := orders[rand.IntN(len(orders))]
			var err error
			switch rand.IntN(4) {
			case 0, 1:
				_, err = s.Capture(t.Context(), c)
			case 2:
				_, err = s.Cancel(t.Context(), c.OrderID)
			case 3:
				err = s.Settle(t.Context(), c.OrderID)
			}
			if err != nil && !errors.Is(err, ErrSettled) && !errors.Is(err, ErrNotHeld) {
				t.Error(err)
			}
		}
	})
	wantAudit(t, s)
}

func TestDatabaseRefusesBadEntries(t *testing.T) {
	s := setup(t)
	customer(t, s, 1000)
	for name, sql := range map[string]string{
		"unbalanced": `WITH t AS (INSERT INTO transfers (reference, kind) VALUES ('x', 'topup') RETURNING id)
			INSERT INTO entries (transfer_id, account_id, amount) SELECT id, 'escrow', 5 FROM t`,
		"rewriting history": `UPDATE entries SET amount = amount * 2`,
		"deleting history":  `DELETE FROM entries`,
		"overdraft":         `UPDATE accounts SET balance = -1 WHERE id = 'escrow'`,
	} {
		if _, err := s.db.Exec(t.Context(), sql); !pg.IsCode(err, "23514") {
			t.Errorf("%s: %v, want check violation", name, err)
		}
	}
	wantAudit(t, s)
}

// Orders that were paid before the escrow was divided are finished from the old account.
func TestOldEscrowIsPaidOut(t *testing.T) {
	s := setup(t)
	buyer := customer(t, s, 1000)
	var old []uuid.UUID
	for range 2 {
		c := Charge{uuid.New(), buyer, 1, 300}
		old = append(old, c.OrderID)
		if _, err := s.db.Exec(t.Context(), `INSERT INTO payments (order_id, customer_id, shop_id, amount, status) VALUES ($1, $2, $3, $4, 'captured')`,
			c.OrderID, c.CustomerID, c.ShopID, c.Amount); err != nil {
			t.Fatal(err)
		}
		if err := pgx.BeginFunc(t.Context(), s.db, func(tx pgx.Tx) error {
			return transfer(t.Context(), tx, c.OrderID.String(), "capture", entry{customerAccount(buyer), -c.Amount}, entry{escrow, c.Amount})
		}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Capture(t.Context(), Charge{uuid.New(), buyer, 1, 100}); err != nil {
		t.Fatal(err)
	}
	if a, _ := s.Audit(t.Context()); !a.OK || a.Escrow != 700 {
		t.Errorf("old and new together: %+v", a)
	}
	if err := s.Settle(t.Context(), old[0]); err != nil {
		t.Error(err)
	}
	if st, err := s.Cancel(t.Context(), old[1]); st != Refunded || err != nil {
		t.Error(st, err)
	}
	if left, err := balanceOf(t.Context(), s.db, escrow); left != 0 || err != nil {
		t.Errorf("left in the old account: %d, %v", left, err)
	}
	if a, _ := s.Audit(t.Context()); !a.OK || a.Escrow != 100 || a.Revenue != 30 {
		t.Errorf("audit: %+v", a)
	}
	wantBalance(t, s, buyer, 600)
}

func TestOrdersAreSpreadOverAllParts(t *testing.T) {
	seen := map[string]bool{}
	for range 2000 {
		seen[part(escrow, uuid.New())] = true
	}
	if len(seen) != parts || !seen["escrow:00"] || !seen["escrow:15"] {
		t.Errorf("parts in use: %d", len(seen))
	}
}
