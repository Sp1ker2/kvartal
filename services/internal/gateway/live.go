package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/google/uuid"
)

const maxViewers = 2000

// Hub sends the live city to browsers as Server-Sent Events. Everybody sees
// the couriers, a customer also sees own orders, an operator sees all of them.
type Hub struct {
	ctx     context.Context
	watched func() // tells the city that somebody is looking

	mu      sync.Mutex
	viewers map[*viewer]struct{}
	city    []byte // the last picture, so a new viewer does not start with a blank map
}

type viewer struct {
	customer uuid.UUID
	operator bool
	out      chan []byte
}

// NewHub works until ctx is cancelled; then it lets all viewers go.
func NewHub(ctx context.Context, watched func()) *Hub {
	h := &Hub{ctx: ctx, watched: watched, viewers: map[*viewer]struct{}{}}
	go func() {
		for every := time.NewTicker(10 * time.Second); ; {
			select {
			case <-ctx.Done():
				return
			case <-every.C:
				if h.count() > 0 {
					watched()
				}
			}
		}
	}()
	return h
}

func (h *Hub) count() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.viewers)
}

func (h *Hub) City(data []byte) {
	msg := frame("city", data)
	h.mu.Lock()
	defer h.mu.Unlock()
	h.city = msg
	for v := range h.viewers {
		h.send(v, msg)
	}
}

func (h *Hub) Order(data []byte) {
	var e struct {
		CustomerID uuid.UUID `json:"customerId"`
	}
	if err := json.Unmarshal(data, &e); err != nil {
		slog.Error("bad order event", "err", err)
		return
	}
	msg := frame("order", data)
	h.mu.Lock()
	defer h.mu.Unlock()
	for v := range h.viewers {
		if v.operator || (e.CustomerID != uuid.Nil && v.customer == e.CustomerID) {
			h.send(v, msg)
		}
	}
}

// send never waits. A viewer who does not keep up is disconnected: the browser
// connects again and loads the current state, which is better than old news.
func (h *Hub) send(v *viewer, msg []byte) {
	select {
	case v.out <- msg:
	default:
		h.drop(v)
	}
}

func (h *Hub) drop(v *viewer) {
	if _, ok := h.viewers[v]; ok {
		delete(h.viewers, v)
		close(v.out)
	}
}

func frame(event string, data []byte) []byte {
	return fmt.Appendf(nil, "event: %s\ndata: %s\n\n", event, data)
}

func (h *Hub) serve(w http.ResponseWriter, r *http.Request, customer uuid.UUID, operator bool) {
	v := &viewer{customer: customer, operator: operator, out: make(chan []byte, 64)}
	h.mu.Lock()
	if len(h.viewers) >= maxViewers {
		h.mu.Unlock()
		w.Header().Set("Retry-After", "10")
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	h.viewers[v] = struct{}{}
	if h.city != nil {
		v.out <- h.city
	}
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		h.drop(v)
	}()
	h.watched()

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no") // nginx must not hold events back
	conn := http.NewResponseController(w)
	write := func(msg []byte) bool {
		_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
		_, err := w.Write(msg)
		return err == nil && conn.Flush() == nil
	}
	if !write([]byte("retry: 2000\n\n")) {
		return
	}
	ping := time.NewTicker(15 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-h.ctx.Done():
			return
		case <-r.Context().Done():
			return
		case <-ping.C:
			if !write([]byte(": ping\n\n")) {
				return
			}
		case msg, ok := <-v.out:
			if !ok || !write(msg) {
				return
			}
		}
	}
}
