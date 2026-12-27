package gateway

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/google/uuid"

	"kvartal/services/internal/web"
)

// State is everything the control panel shows about the health of the business.
// A part is null when its service does not answer; the others are still shown.
type State struct {
	Stock    *StockState    `json:"stock"`
	Money    *MoneyState    `json:"money"`
	Delivery map[string]any `json:"delivery"`
	// Verdict compares two databases that share no transaction: ok, moving
	// (money of unfinished orders is between them), broken or unknown.
	Verdict string `json:"verdict"`
}

type StockState struct {
	OK            bool             `json:"ok"`
	WrongProducts int64            `json:"wrongProducts"`
	HeldTotal     int64            `json:"heldTotal"`
	SettledTotal  int64            `json:"settledTotal"`
	Orders        map[string]int64 `json:"orders"`
	Unsent        int64            `json:"unsentEvents"`
}

type MoneyState struct {
	OK            bool  `json:"ok"`
	TotalBalance  int64 `json:"totalBalance"`
	WrongBalances int64 `json:"wrongBalances"`
	Escrow        int64 `json:"escrow"`
	Settled       int64 `json:"settled"`
	Revenue       int64 `json:"revenue"`
	Transfers     int64 `json:"transfers"`
}

func verdict(stock *StockState, money *MoneyState) string {
	switch {
	case stock == nil || money == nil:
		return "unknown"
	case !stock.OK || !money.OK:
		return "broken"
	case stock.HeldTotal == money.Escrow && stock.SettledTotal == money.Settled:
		return "ok"
	case stock.Orders["awaiting_payment"]+stock.Orders["cancelling"]+stock.Orders["delivered"] > 0:
		return "moving"
	}
	return "broken"
}

// State is counted at most once a second, however many panels are open.
func (g *Gateway) State(ctx context.Context) State {
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	if time.Since(g.stateAt) < time.Second {
		return g.state
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	var s State
	for attempt := range 3 {
		s = g.collect(ctx)
		// The two audits are taken at slightly different moments, so one
		// mismatch proves nothing. A real one does not go away.
		if s.Verdict = verdict(s.Stock, s.Money); s.Verdict == "ok" || s.Verdict == "unknown" || attempt == 2 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	g.state, g.stateAt = s, time.Now()
	return s
}

func (g *Gateway) collect(ctx context.Context) (s State) {
	var stock StockState
	var money MoneyState
	var wg sync.WaitGroup
	wg.Go(func() {
		if g.read(ctx, "GET", g.OrdersURL+"/api/audit", nil, &stock) == nil {
			s.Stock = &stock
		}
	})
	wg.Go(func() {
		if g.read(ctx, "GET", g.PaymentsURL+"/audit", nil, &money) == nil {
			s.Money = &money
		}
	})
	wg.Go(func() {
		var d map[string]any
		if g.read(ctx, "GET", g.DispatcherURL+"/stats", nil, &d) == nil {
			s.Delivery = d
		}
	})
	wg.Wait()
	return s
}

func (g *Gateway) controlRoutes(mux *http.ServeMux) {
	enter := func(allowed func(r *http.Request) error) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			web.Handler(func(r *http.Request) (int, any, error) {
				if err := allowed(r); err != nil {
					return 0, nil, err
				}
				_, err := g.login(w, r, operator)
				return 200, struct{}{}, err
			}).ServeHTTP(w, r)
		}
	}
	mux.HandleFunc("POST /api/control/demo", enter(func(*http.Request) error {
		if !g.Demo {
			return web.Fail(403, "demo_off", "demo access is switched off")
		}
		return nil
	}))
	mux.HandleFunc("POST /api/control/login", enter(func(r *http.Request) error {
		var in struct {
			Password string `json:"password"`
		}
		if err := web.Read(r, &in); err != nil {
			return err
		}
		if g.OperatorPassword == "" || !same(in.Password, g.OperatorPassword) {
			return web.Fail(401, "wrong_password", "wrong password")
		}
		return nil
	}))

	handle := func(pattern string, fn web.Handler) {
		mux.Handle(pattern, web.Handler(func(r *http.Request) (int, any, error) {
			if _, err := g.user(r, operator); err != nil {
				return 0, nil, err
			}
			return fn(r)
		}))
	}
	mux.HandleFunc("GET /api/control/live", func(w http.ResponseWriter, r *http.Request) {
		if _, err := g.user(r, operator); err != nil {
			web.Handler(func(*http.Request) (int, any, error) { return 0, nil, err }).ServeHTTP(w, r)
			return
		}
		g.hub.serve(w, r, uuid.Nil, true)
	})
	handle("GET /api/control/state", func(r *http.Request) (int, any, error) { return 200, g.State(r.Context()), nil })
	handle("GET /api/control/orders", func(r *http.Request) (int, any, error) {
		return g.call(r.Context(), "GET", g.OrdersURL+"/api/orders", "", nil)
	})
	handle("GET /api/control/orders/{id}/history", func(r *http.Request) (int, any, error) {
		id, err := uuid.Parse(r.PathValue("id"))
		if err != nil {
			return 0, nil, web.Fail(404, "not_found", "no such order")
		}
		return g.call(r.Context(), "GET", g.OrdersURL+"/api/orders/"+id.String()+"/history", "", nil)
	})

	// Ways to break things. Every one of them ends by itself.
	handle("POST /api/control/rush", func(r *http.Request) (int, any, error) {
		return g.call(r.Context(), "POST", g.LifeURL+"/rush", "", map[string]int{"seconds": 30})
	})
	handle("POST /api/control/break", func(r *http.Request) (int, any, error) {
		var in struct {
			CourierID *int `json:"courierId"`
		}
		if err := web.Read(r, &in); err != nil {
			return 0, nil, err
		}
		return g.call(r.Context(), "POST", g.LifeURL+"/break", "", map[string]any{"courierId": in.CourierID, "seconds": 25})
	})
	handle("POST /api/control/outage", func(r *http.Request) (int, any, error) {
		var in struct {
			Mode string `json:"mode"`
		}
		if err := web.Read(r, &in); err != nil {
			return 0, nil, err
		}
		return g.call(r.Context(), "POST", g.PaymentsURL+"/outage", "", map[string]any{"mode": in.Mode, "seconds": 20})
	})
	handle("POST /api/control/roads/{id}/close", func(r *http.Request) (int, any, error) {
		id, err := strconv.Atoi(r.PathValue("id"))
		if err != nil {
			return 0, nil, web.Fail(404, "not_found", "no such street")
		}
		return g.call(r.Context(), "POST", fmt.Sprintf("%s/roads/%d/close?seconds=40", g.DispatcherURL, id), "", nil)
	})
}
