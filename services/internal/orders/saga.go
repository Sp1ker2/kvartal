package orders

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Payments is the part of the payments API that the saga needs. All calls
// must be idempotent by order id.
type Payments interface {
	Charge(ctx context.Context, o Order) (status string, err error)
	Cancel(ctx context.Context, orderID uuid.UUID) error
	Settle(ctx context.Context, orderID uuid.UUID) error
}

// Saga drives every unfinished order to its next stop: paid,
// completed or cancelled.
//
// The state is in the database, not in memory. If the process dies between two
// steps, the lease of the order runs out and any replica repeats the step.
type Saga struct {
	Orders   *Service
	Payments Payments
	Workers  int
	Poll     time.Duration
	Lease    time.Duration // must be longer than one attempt can take
	MaxDelay time.Duration
}

func (s *Saga) Run(ctx context.Context) {
	var wg sync.WaitGroup
	for range s.Workers {
		wg.Go(func() {
			for ctx.Err() == nil {
				found, err := s.step(ctx)
				if err != nil && ctx.Err() == nil {
					slog.Error("saga step", "err", err)
				}
				if found && err == nil {
					continue // there may be more work
				}
				select {
				case <-ctx.Done():
				case <-time.After(jitter(s.Poll)):
				}
			}
		})
	}
	wg.Wait()
}

func (s *Saga) step(ctx context.Context) (found bool, err error) {
	o, err := s.claim(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	// An attempt already started is finished even during shutdown.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.Lease/2)
	defer cancel()
	switch o.Status {
	case Cancelling:
		return true, s.finish(ctx, o, s.Payments.Cancel, Cancelled)
	case Delivered:
		return true, s.finish(ctx, o, s.Payments.Settle, Completed)
	}
	return true, s.charge(ctx, o)
}

// claim takes one due order and hides it from the others for the lease time.
// SKIP LOCKED lets workers pass each other instead of queueing.
func (s *Saga) claim(ctx context.Context) (Order, error) {
	var id uuid.UUID
	err := s.Orders.db.QueryRow(ctx, `UPDATE orders SET attempts = attempts + 1, next_attempt_at = now() + $1::interval
		WHERE id = (SELECT id FROM orders WHERE status IN ('awaiting_payment', 'cancelling', 'delivered') AND next_attempt_at <= now()
		            ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED)
		RETURNING id`, s.Lease).Scan(&id)
	if err != nil {
		return Order{}, err
	}
	return s.Orders.Get(ctx, id)
}

func (s *Saga) charge(ctx context.Context, o Order) error {
	if time.Now().After(o.PayUntil) {
		return ignoreMoved(s.Orders.move(ctx, o.ID, Cancelling, "payment_timeout"))
	}
	status, err := s.Payments.Charge(ctx, o)
	if err != nil {
		// Unknown result: the money may have been taken. Repeating is safe, and
		// so is cancelling later, because Cancel returns whatever was taken.
		return s.retry(ctx, o, err)
	}
	switch status {
	case "captured":
		// If the customer has cancelled meanwhile, move refuses, and the
		// cancelling step returns the money.
		return ignoreMoved(s.Orders.move(ctx, o.ID, Paid, ""))
	case "declined":
		return ignoreMoved(s.Orders.move(ctx, o.ID, Cancelled, "not_enough_money"))
	case "cancelled", "refunded":
		return ignoreMoved(s.Orders.move(ctx, o.ID, Cancelling, "payment_cancelled"))
	}
	return s.retry(ctx, o, fmt.Errorf("unexpected payment status %q", status))
}

// finish returns the money or pays the shop. It never gives up: somebody is
// waiting for this money.
func (s *Saga) finish(ctx context.Context, o Order, pay func(context.Context, uuid.UUID) error, to Status) error {
	if err := pay(ctx, o.ID); err != nil {
		return s.retry(ctx, o, err)
	}
	return ignoreMoved(s.Orders.move(ctx, o.ID, to, ""))
}

// retry plans the next attempt with exponential backoff. The version check
// keeps a cancellation made meanwhile from being delayed.
func (s *Saga) retry(ctx context.Context, o Order, cause error) error {
	delay := s.MaxDelay
	if o.attempts < 16 {
		delay = min(delay, s.Poll<<o.attempts)
	}
	slog.Warn("payment step will be repeated", "order", o.ID, "status", o.Status, "attempt", o.attempts, "err", cause)
	_, err := s.Orders.db.Exec(ctx, `UPDATE orders SET next_attempt_at = now() + $3::interval WHERE id = $1 AND version = $2`,
		o.ID, o.Version, jitter(delay))
	return err
}

func jitter(d time.Duration) time.Duration { return d/2 + rand.N(d/2+1) }

// ignoreMoved: another worker or the customer changed the order first.
func ignoreMoved(_ Order, err error) error {
	if errors.Is(err, ErrTransition) {
		return nil
	}
	return err
}

// PaymentsClient calls the payments service over HTTP.
type PaymentsClient struct {
	URL  string
	HTTP *http.Client
}

func (c *PaymentsClient) Charge(ctx context.Context, o Order) (string, error) {
	return c.post(ctx, "/payments", map[string]any{
		"orderId": o.ID, "customerId": o.CustomerID, "shopId": o.ShopID, "amount": o.Total})
}

func (c *PaymentsClient) Cancel(ctx context.Context, orderID uuid.UUID) error {
	_, err := c.post(ctx, "/payments/"+orderID.String()+"/cancel", nil)
	return err
}

func (c *PaymentsClient) Settle(ctx context.Context, orderID uuid.UUID) error {
	_, err := c.post(ctx, "/payments/"+orderID.String()+"/settle", nil)
	return err
}

func (c *PaymentsClient) post(ctx context.Context, path string, body any) (string, error) {
	data, err := json.Marshal(body)
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", c.URL+path, bytes.NewReader(data))
	if err != nil {
		return "", err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("payments answered %d", resp.StatusCode)
	}
	var out struct {
		Status string `json:"status"`
	}
	return out.Status, json.NewDecoder(resp.Body).Decode(&out)
}
