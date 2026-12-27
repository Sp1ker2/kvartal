package orders

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"kvartal/services/internal/pg/pgtest"
)

// setup creates shop 1 with products 1 and 2: 10 pieces each, 100.00 and 50.00.
func setup(t *testing.T) *Service {
	t.Parallel()
	s := New(pgtest.New(t, Migrations), time.Minute)
	if _, err := s.db.Exec(t.Context(), `INSERT INTO shops VALUES (1, 'Shop'), (2, 'Other');
		INSERT INTO products (id, shop_id, name, price, received, on_hand) VALUES (1, 1, 'Bread', 10000, 10, 10), (2, 1, 'Milk', 5000, 10, 10)`); err != nil {
		t.Fatal(err)
	}
	return s
}

func parallel(n int, fn func(i int)) {
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() { fn(i) })
	}
	wg.Wait()
}

func request(items ...ItemRequest) Request { return Request{uuid.New(), 1, 0, items} }

func place(t *testing.T, s *Service, req Request) Order {
	t.Helper()
	o, _, err := s.Place(t.Context(), uuid.NewString(), req)
	if err != nil {
		t.Fatal(err)
	}
	return o
}

func wantStock(t *testing.T, s *Service, product, onHand, reserved int64) {
	t.Helper()
	var h, r int64
	if err := s.db.QueryRow(t.Context(), `SELECT on_hand, reserved FROM products WHERE id = $1`, product).Scan(&h, &r); err != nil {
		t.Fatal(err)
	}
	if h != onHand || r != reserved {
		t.Errorf("product %d: on hand %d, reserved %d, want %d and %d", product, h, r, onHand, reserved)
	}
	if a, err := s.Audit(t.Context()); err != nil || !a.OK {
		t.Errorf("audit failed: %+v, %v", a, err)
	}
}

func TestHundredBuyersTenItems(t *testing.T) {
	s := setup(t)
	var sold, refused atomic.Int32
	parallel(100, func(int) {
		_, _, err := s.Place(t.Context(), "k", request(ItemRequest{1, 1}))
		var shortage *ShortageError
		switch {
		case err == nil:
			sold.Add(1)
		case errors.As(err, &shortage):
			refused.Add(1)
		default:
			t.Error(err)
		}
	})
	if sold.Load() != 10 || refused.Load() != 90 {
		t.Errorf("sold %d, refused %d, want 10 and 90", sold.Load(), refused.Load())
	}
	wantStock(t, s, 1, 10, 10)
}

func TestOrderIsAllOrNothing(t *testing.T) {
	s := setup(t)
	_, _, err := s.Place(t.Context(), "k", request(ItemRequest{1, 3}, ItemRequest{2, 11}))
	var shortage *ShortageError
	if !errors.As(err, &shortage) || len(shortage.Items) != 1 || shortage.Items[0] != (Shortage{2, 11, 10}) {
		t.Fatalf("got %v", err)
	}
	wantStock(t, s, 1, 10, 0)
}

func TestOppositeItemOrderDoesNotDeadlock(t *testing.T) {
	s := setup(t)
	parallel(40, func(i int) {
		items := []ItemRequest{{1, 1}, {2, 1}}
		if i%2 == 0 {
			items[0], items[1] = items[1], items[0]
		}
		_, _, err := s.Place(t.Context(), "k", request(items...))
		var shortage *ShortageError
		if err != nil && !errors.As(err, &shortage) {
			t.Error(err)
		}
	})
	wantStock(t, s, 1, 10, 10)
	wantStock(t, s, 2, 10, 10)
}

func TestDoubleClickCreatesOneOrder(t *testing.T) {
	s := setup(t)
	req := request(ItemRequest{1, 2}, ItemRequest{2, 1})
	var created atomic.Int32
	ids := make([]uuid.UUID, 20)
	parallel(20, func(i int) {
		o, isNew, err := s.Place(t.Context(), "same-key", req)
		if err != nil {
			t.Error(err)
		}
		if isNew {
			created.Add(1)
		}
		ids[i] = o.ID
		if o.Total != 25000 || len(o.Items) != 2 {
			t.Errorf("order: %+v", o)
		}
	})
	for _, id := range ids {
		if id != ids[0] {
			t.Fatal("different orders for one key")
		}
	}
	if created.Load() != 1 {
		t.Errorf("created %d orders", created.Load())
	}
	wantStock(t, s, 1, 10, 2)

	req.Items[0].Quantity = 5
	if _, _, err := s.Place(t.Context(), "same-key", req); !errors.Is(err, ErrKeyReused) {
		t.Errorf("other request with the same key: %v", err)
	}
}

func TestUnknownShopOrProduct(t *testing.T) {
	s := setup(t)
	for name, req := range map[string]Request{
		"shop":                  {uuid.New(), 99, 0, []ItemRequest{{1, 1}}},
		"product":               {uuid.New(), 1, 0, []ItemRequest{{99, 1}}},
		"product of other shop": {uuid.New(), 2, 0, []ItemRequest{{1, 1}}},
	} {
		if _, _, err := s.Place(t.Context(), "k", req); !errors.Is(err, ErrProduct) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestStockFollowsStatus(t *testing.T) {
	s := setup(t)
	move := func(o Order, to Status) {
		t.Helper()
		if _, err := s.move(t.Context(), o.ID, to, ""); err != nil {
			t.Fatal(err)
		}
	}
	paid := place(t, s, request(ItemRequest{1, 3}))
	wantStock(t, s, 1, 10, 3)
	move(paid, Paid)
	wantStock(t, s, 1, 7, 0)
	if _, err := s.move(t.Context(), paid.ID, Paid, ""); !errors.Is(err, ErrTransition) {
		t.Errorf("paid twice: %v", err)
	}
	move(paid, Cancelling)
	wantStock(t, s, 1, 7, 0) // goods come back only after the refund
	move(paid, Cancelled)
	wantStock(t, s, 1, 10, 0)

	unpaid := place(t, s, request(ItemRequest{1, 4}))
	move(unpaid, Cancelling)
	move(unpaid, Cancelled)
	wantStock(t, s, 1, 10, 0)

	history, err := s.History(t.Context(), paid.ID)
	if err != nil || len(history) != 4 || history[3].Status != Cancelled {
		t.Errorf("history: %+v, %v", history, err)
	}
}

func TestListAndRestock(t *testing.T) {
	s := setup(t)
	mine := request(ItemRequest{1, 8})
	place(t, s, mine)
	place(t, s, request(ItemRequest{2, 1}))
	if got, err := s.List(t.Context(), mine.CustomerID, 50); err != nil || len(got) != 1 || got[0].Items[0].Quantity != 8 {
		t.Errorf("my orders: %+v, %v", got, err)
	}
	if got, err := s.List(t.Context(), uuid.Nil, 50); err != nil || len(got) != 2 {
		t.Errorf("all orders: %+v, %v", got, err)
	}
	if n, err := s.Restock(t.Context(), 9); err != nil || n != 1 {
		t.Errorf("restocked %d, %v", n, err)
	}
	wantStock(t, s, 1, 17, 8)
	wantStock(t, s, 2, 10, 1)
}
