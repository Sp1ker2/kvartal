package payments

import (
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/google/uuid"

	"kvartal/services/internal/web"
)

// Handler is an internal API: it has no authentication and must be reachable
// only by other services.
func Handler(s *Service) http.Handler {
	pay := http.NewServeMux()
	pay.Handle("POST /payments", web.Handler(func(r *http.Request) (int, any, error) {
		var c Charge
		if err := web.Read(r, &c); err != nil {
			return 0, nil, err
		}
		if c.OrderID == uuid.Nil || c.CustomerID == uuid.Nil || c.ShopID < 1 || c.Amount < 1 {
			return 0, nil, web.Fail(422, "validation", "orderId, customerId, shopId and a positive amount are required")
		}
		status, err := s.Capture(r.Context(), c)
		return reply(status, err)
	}))
	pay.Handle("POST /payments/{id}/cancel", web.Handler(func(r *http.Request) (int, any, error) {
		id, err := orderID(r)
		if err != nil {
			return 0, nil, err
		}
		status, err := s.Cancel(r.Context(), id)
		return reply(status, err)
	}))
	pay.Handle("POST /payments/{id}/settle", web.Handler(func(r *http.Request) (int, any, error) {
		id, err := orderID(r)
		if err != nil {
			return 0, nil, err
		}
		return reply(Settled, s.Settle(r.Context(), id))
	}))

	var outage Outage
	mux := http.NewServeMux()
	mux.Handle("/payments", outage.Wrap(pay))
	mux.Handle("/payments/", outage.Wrap(pay))
	// Unlike /healthz, this one fails together with the payments, so monitoring
	// sees an outage made for a demo, and Docker does not.
	mux.Handle("GET /ready", outage.Wrap(web.Handler(func(r *http.Request) (int, any, error) {
		return 200, struct{}{}, s.db.Ping(r.Context())
	})))
	mux.Handle("POST /outage", web.Handler(outage.set))
	mux.Handle("GET /audit", web.Handler(func(r *http.Request) (int, any, error) {
		a, err := s.Audit(r.Context())
		return 200, a, err
	}))
	mux.Handle("GET /customers/{id}/balance", web.Handler(func(r *http.Request) (int, any, error) {
		id, err := orderID(r)
		if err != nil {
			return 0, nil, err
		}
		balance, err := s.Balance(r.Context(), id)
		return 200, map[string]int64{"balance": balance}, err
	}))
	mux.Handle("POST /customers/{id}/topup", web.Handler(func(r *http.Request) (int, any, error) {
		id, err := orderID(r)
		if err != nil {
			return 0, nil, err
		}
		var in struct {
			Reference string `json:"reference"`
			Amount    int64  `json:"amount"`
		}
		if err := web.Read(r, &in); err != nil {
			return 0, nil, err
		}
		if in.Reference == "" || in.Amount < 1 || in.Amount > 100_000_000 {
			return 0, nil, web.Fail(422, "validation", "reference and an amount up to 1 000 000 hryvnias are required")
		}
		// Scoped by customer: one cannot use up another's reference.
		balance, err := s.TopUp(r.Context(), id, id.String()+":"+in.Reference, in.Amount)
		return 200, map[string]int64{"balance": balance}, err
	}))
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if s.db.Ping(r.Context()) != nil {
			w.WriteHeader(503)
		}
	})
	return mux
}

func orderID(r *http.Request) (uuid.UUID, error) {
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		return id, web.Fail(404, "not_found", "no such id")
	}
	return id, nil
}

func reply(status Status, err error) (int, any, error) {
	switch {
	case errors.Is(err, ErrMismatch):
		return 0, nil, web.Fail(409, "mismatch", err.Error())
	case errors.Is(err, ErrSettled):
		return 0, nil, web.Fail(409, "settled", err.Error())
	case errors.Is(err, ErrNotHeld):
		return 0, nil, web.Fail(409, "not_held", err.Error())
	}
	return 200, map[string]Status{"status": status}, err
}

// Outage breaks the payment API on purpose, for demos and tests.
type Outage struct {
	mu    sync.Mutex
	mode  string
	until time.Time
}

const (
	Refuse       = "refuse"        // requests fail before doing anything
	LoseResponse = "lose_response" // the money moves, but the caller sees an error
)

func (o *Outage) Set(mode string, d time.Duration) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.mode, o.until = mode, time.Now().Add(d)
}

func (o *Outage) set(r *http.Request) (int, any, error) {
	var in struct {
		Mode    string `json:"mode"`
		Seconds int    `json:"seconds"`
	}
	if err := web.Read(r, &in); err != nil {
		return 0, nil, err
	}
	if (in.Mode != Refuse && in.Mode != LoseResponse) || in.Seconds < 0 || in.Seconds > 120 {
		return 0, nil, web.Fail(422, "validation", "mode is refuse or lose_response, seconds is 0 to 120")
	}
	o.Set(in.Mode, time.Duration(in.Seconds)*time.Second)
	return 200, in, nil
}

func (o *Outage) Wrap(next http.Handler) http.Handler {
	unavailable := web.Handler(func(*http.Request) (int, any, error) {
		return 0, nil, web.Fail(503, "unavailable", "payments are switched off")
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o.mu.Lock()
		mode, active := o.mode, time.Now().Before(o.until)
		o.mu.Unlock()
		if !active {
			next.ServeHTTP(w, r)
			return
		}
		if mode == LoseResponse {
			next.ServeHTTP(&discard{header: http.Header{}}, r)
		}
		unavailable.ServeHTTP(w, r)
	})
}

type discard struct{ header http.Header }

func (d *discard) Header() http.Header         { return d.header }
func (d *discard) Write(b []byte) (int, error) { return len(b), nil }
func (d *discard) WriteHeader(int)             {}
