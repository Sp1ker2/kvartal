package orders

import (
	"context"
	"log/slog"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nats-io/nats.go/jetstream"
)

// Publisher must return only after the broker has stored the message.
type Publisher interface {
	Publish(ctx context.Context, subject, id string, data []byte) error
}

// Relay sends saved events. A crash after sending but before deleting repeats
// an event: the broker drops it by id, and consumers can compare versions.
type Relay struct {
	Orders *Service
	To     Publisher
	Poll   time.Duration
}

func (r *Relay) Run(ctx context.Context) {
	for ctx.Err() == nil {
		n, err := r.flush(ctx)
		if err != nil && ctx.Err() == nil {
			slog.Error("send events", "err", err)
		}
		if n > 0 && err == nil {
			continue
		}
		select {
		case <-ctx.Done():
		case <-time.After(r.Poll):
		}
	}
}

func (r *Relay) flush(ctx context.Context) (sent int, err error) {
	var failure error
	err = pgx.BeginFunc(ctx, r.Orders.db, func(tx pgx.Tx) error {
		// One relay at a time, otherwise events of an order could be reordered.
		var leader bool
		if err := tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock(4202)`).Scan(&leader); err != nil || !leader {
			return err
		}
		type row struct {
			ID      int64
			Subject string
			Payload []byte
		}
		rows, _ := tx.Query(ctx, `SELECT id, subject, payload FROM outbox ORDER BY id LIMIT 100`)
		batch, err := pgx.CollectRows(rows, pgx.RowToStructByPos[row])
		if err != nil {
			return err
		}
		var done []int64
		for _, e := range batch {
			if failure = r.To.Publish(ctx, e.Subject, strconv.FormatInt(e.ID, 10), e.Payload); failure != nil {
				break // keep the order: the rest waits
			}
			done = append(done, e.ID)
		}
		sent = len(done)
		_, err = tx.Exec(ctx, `DELETE FROM outbox WHERE id = ANY($1)`, done)
		return err
	})
	if err == nil {
		err = failure
	}
	return sent, err
}

// Stream publishes to NATS JetStream.
type Stream struct{ JS jetstream.JetStream }

func (s Stream) Publish(ctx context.Context, subject, id string, data []byte) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	_, err := s.JS.Publish(ctx, subject, data, jetstream.WithMsgID("orders-"+id))
	return err
}
