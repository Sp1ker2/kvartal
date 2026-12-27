package orders

import (
	"bytes"
	"context"
	"errors"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	"kvartal/services/internal/payments"
	"kvartal/services/internal/pg/pgtest"
)

// world is both real services with their own databases, connected over HTTP.
type world struct {
	orders *Service
	money  *payments.Service
	url    string
}

func newWorld(t *testing.T, sagas int) *world {
	w := &world{orders: setup(t), money: payments.New(pgtest.New(t, payments.Migrations))}
	srv := httptest.NewServer(payments.Handler(w.money))
	w.url = srv.URL
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		parallel(sagas, func(int) { // several replicas of the orders service
			(&Saga{Orders: w.orders, Payments: &PaymentsClient{w.url, srv.Client()},
				Workers: 4, Poll: 5 * time.Millisecond, Lease: 5 * time.Second, MaxDelay: 50 * time.Millisecond}).Run(ctx)
		})
	}()
	t.Cleanup(func() { cancel(); <-done; srv.Close() })
	return w
}

func (w *world) customer(t *testing.T, money int64) uuid.UUID {
	t.Helper()
	id := uuid.New()
	if _, err := w.money.TopUp(t.Context(), id, id.String(), money); err != nil {
		t.Fatal(err)
	}
	return id
}

func (w *world) outage(t *testing.T, mode, seconds string) {
	t.Helper()
	resp, err := http.Post(w.url+"/outage", "application/json", bytes.NewBufferString(`{"mode":"`+mode+`","seconds":`+seconds+`}`))
	if err != nil || resp.StatusCode != 200 {
		t.Fatal(resp, err)
	}
	resp.Body.Close()
}

func (w *world) wait(t *testing.T, id uuid.UUID, want Status) Order {
	t.Helper()
	var o Order
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		var err error
		if o, err = w.orders.Get(t.Context(), id); err != nil {
			t.Fatal(err)
		}
		if o.Status == want {
			return o
		}
	}
	t.Fatalf("order is %s (%s), want %s", o.Status, o.Reason, want)
	return o
}

// consistent checks both databases and that they agree about the money.
func (w *world) consistent(t *testing.T) {
	t.Helper()
	stock, err := w.orders.Audit(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	money, err := w.money.Audit(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if !stock.OK || !money.OK || stock.HeldTotal != money.Escrow || stock.SettledTotal != money.Settled {
		t.Errorf("services disagree:\n%+v\n%+v", stock, money)
	}
}

func TestPaidAndDeclined(t *testing.T) {
	w := newWorld(t, 1)
	rich, poor := request(ItemRequest{1, 1}), request(ItemRequest{1, 1})
	rich.CustomerID, poor.CustomerID = w.customer(t, 10000), w.customer(t, 9999)
	w.wait(t, place(t, w.orders, rich).ID, Paid)
	if o := w.wait(t, place(t, w.orders, poor).ID, Cancelled); o.Reason != "not_enough_money" {
		t.Errorf("reason: %q", o.Reason)
	}
	wantStock(t, w.orders, 1, 9, 0)
	w.consistent(t)
}

func TestDeliveredOrderPaysTheShop(t *testing.T) {
	w := newWorld(t, 2)
	req := request(ItemRequest{1, 1})
	req.CustomerID = w.customer(t, 10000)
	o := place(t, w.orders, req)
	if _, err := w.orders.Deliver(t.Context(), o.ID); !errors.Is(err, ErrTransition) {
		t.Errorf("delivered before pickup: %v", err)
	}
	w.wait(t, o.ID, Paid)
	w.outage(t, payments.LoseResponse, "1") // the shop must not be paid twice
	for range 2 {
		if _, err := w.orders.PickUp(t.Context(), o.ID); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := w.orders.Cancel(t.Context(), o.ID, "customer"); !errors.Is(err, ErrTransition) {
		t.Errorf("cancelled on the way: %v", err)
	}
	for range 2 {
		if _, err := w.orders.Deliver(t.Context(), o.ID); err != nil {
			t.Fatal(err)
		}
	}
	w.wait(t, o.ID, Completed)
	if a, _ := w.money.Audit(t.Context()); a.Escrow != 0 || a.Revenue != 1000 || a.Settled != 10000 {
		t.Errorf("money: %+v", a)
	}
	w.consistent(t)
}

// A customer cancels while the courier takes the parcel. Exactly one wins.
func TestCancelAgainstPickup(t *testing.T) {
	w := newWorld(t, 1)
	if _, err := w.orders.db.Exec(t.Context(), `UPDATE products SET received = 60, on_hand = 60`); err != nil {
		t.Fatal(err)
	}
	for range 30 {
		req := request(ItemRequest{1, 1})
		req.CustomerID = w.customer(t, 10000)
		o := place(t, w.orders, req)
		w.wait(t, o.ID, Paid)
		var errs [2]error
		parallel(2, func(i int) {
			if i == 0 {
				_, errs[0] = w.orders.Cancel(t.Context(), o.ID, "customer")
			} else {
				_, errs[1] = w.orders.PickUp(t.Context(), o.ID)
			}
		})
		if (errs[0] == nil) == (errs[1] == nil) {
			t.Fatalf("cancel: %v, pickup: %v", errs[0], errs[1])
		}
		if errs[0] == nil {
			w.wait(t, o.ID, Cancelled)
		}
	}
	w.consistent(t)
}

func TestOrdersSurviveOutage(t *testing.T) {
	for _, mode := range []string{payments.Refuse, payments.LoseResponse} {
		t.Run(mode, func(t *testing.T) {
			w := newWorld(t, 2)
			req := request(ItemRequest{1, 2})
			req.CustomerID = w.customer(t, 50000)
			w.outage(t, mode, "60")
			o := place(t, w.orders, req)
			time.Sleep(200 * time.Millisecond)
			if got, _ := w.orders.Get(t.Context(), o.ID); got.Status != AwaitingPayment {
				t.Errorf("during outage: %s", got.Status)
			}
			w.outage(t, mode, "0")
			w.wait(t, o.ID, Paid)
			if b, _ := w.money.Balance(t.Context(), req.CustomerID); b != 30000 {
				t.Errorf("balance %d, want 30000", b)
			}
			w.consistent(t)
		})
	}
}

// The worst case: the money was taken, nobody knows, and time is up.
func TestTimeoutReturnsHiddenCharge(t *testing.T) {
	w := newWorld(t, 1)
	w.orders.payWindow = 150 * time.Millisecond
	req := request(ItemRequest{1, 1})
	req.CustomerID = w.customer(t, 10000)
	w.outage(t, payments.LoseResponse, "60")
	o := place(t, w.orders, req)
	w.wait(t, o.ID, Cancelling)
	w.outage(t, payments.LoseResponse, "0")
	if o := w.wait(t, o.ID, Cancelled); o.Reason != "payment_timeout" {
		t.Errorf("reason: %q", o.Reason)
	}
	if b, _ := w.money.Balance(t.Context(), req.CustomerID); b != 10000 {
		t.Errorf("balance %d, want all the money back", b)
	}
	wantStock(t, w.orders, 1, 10, 0)
	w.consistent(t)
}

// Many buyers, random cancellations and a failing payment service at once.
func TestChaos(t *testing.T) {
	w := newWorld(t, 3)
	if _, err := w.orders.db.Exec(t.Context(), `UPDATE products SET received = 60, on_hand = 60`); err != nil {
		t.Fatal(err)
	}
	buyers := make([]uuid.UUID, 5)
	for i := range buyers {
		buyers[i] = w.customer(t, 150_000)
	}
	go func() {
		for _, mode := range []string{payments.LoseResponse, payments.Refuse, payments.LoseResponse} {
			w.money.TopUp(context.Background(), buyers[0], mode, 1) // more traffic on the same account
			resp, err := http.Post(w.url+"/outage", "application/json", bytes.NewBufferString(`{"mode":"`+mode+`","seconds":1}`))
			if err == nil {
				resp.Body.Close()
			}
			time.Sleep(300 * time.Millisecond)
		}
	}()
	ids := make([]uuid.UUID, 80)
	parallel(len(ids), func(i int) {
		req := request(ItemRequest{1, 1 + rand.Int64N(2)}, ItemRequest{2, 1})
		req.CustomerID = buyers[i%len(buyers)]
		o, _, err := w.orders.Place(t.Context(), uuid.NewString(), req)
		if err != nil {
			return // sold out
		}
		ids[i] = o.ID
		if i%3 == 0 {
			time.Sleep(rand.N(200 * time.Millisecond))
			if _, err := w.orders.Cancel(t.Context(), o.ID, "customer"); err != nil {
				t.Error(err)
			}
		}
	})
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		a, err := w.orders.Audit(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if a.Orders[AwaitingPayment]+a.Orders[Cancelling] == 0 {
			if a.Orders[Paid] == 0 || a.Orders[Cancelled] == 0 {
				t.Errorf("test covers too little: %+v", a.Orders)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("orders are stuck: %+v", a.Orders)
		}
	}
	w.consistent(t)
}
