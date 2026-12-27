package orders

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
)

type flakyBroker struct {
	got   []Event
	calls int
}

func (b *flakyBroker) Publish(_ context.Context, _, _ string, data []byte) error {
	if b.calls++; b.calls%3 == 0 {
		return errors.New("broker is down")
	}
	var e Event
	if err := json.Unmarshal(data, &e); err != nil {
		return err
	}
	b.got = append(b.got, e)
	return nil
}

func TestEventsAreNotLostOrReordered(t *testing.T) {
	s := setup(t)
	o := place(t, s, request(ItemRequest{1, 1}))
	for _, to := range []Status{Paid, Cancelling, Cancelled} {
		if _, err := s.move(t.Context(), o.ID, to, ""); err != nil {
			t.Fatal(err)
		}
	}
	// A refused order must not leave an event.
	if _, _, err := s.Place(t.Context(), "k", request(ItemRequest{1, 99})); err == nil {
		t.Fatal("sold what is not in stock")
	}
	broker := &flakyBroker{}
	relay := &Relay{Orders: s, To: broker}
	for range 5 {
		_, _ = relay.flush(t.Context())
	}
	if len(broker.got) != 4 {
		t.Fatalf("got %d events, want 4", len(broker.got))
	}
	for i, e := range broker.got {
		if e.Version != i+1 || e.OrderID != o.ID {
			t.Errorf("event %d: %+v", i, e)
		}
	}
	if a, _ := s.Audit(t.Context()); a.Unsent != 0 {
		t.Errorf("%d events are left", a.Unsent)
	}
}
