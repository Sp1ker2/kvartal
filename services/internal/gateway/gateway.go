// Package gateway is the only part open to the internet. It knows who is
// asking and what they may do; the services behind it trust it.
package gateway

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"kvartal/services/internal/web"
)

//go:embed migrations/*.sql
var Migrations embed.FS

type Config struct {
	OrdersURL, PaymentsURL, DispatcherURL, LifeURL string
	OperatorPassword                               string
	Demo                                           bool // lets anyone open the control panel
	SecureCookies                                  bool
}

type Gateway struct {
	Config
	db   *pgxpool.Pool
	http *http.Client
	hub  *Hub

	stateMu sync.Mutex
	state   State
	stateAt time.Time
}

func New(cfg Config, db *pgxpool.Pool, hub *Hub) *Gateway {
	return &Gateway{Config: cfg, db: db, hub: hub, http: &http.Client{Timeout: 8 * time.Second}}
}

type role string

const (
	customer role = "customer"
	operator role = "operator"
	lifetime      = 30 * 24 * time.Hour
)

// Customers and operators have different cookies, so one browser can show the
// shop and the control panel side by side.
var cookies = map[role]string{customer: "kvartal", operator: "kvartal_operator"}

var errLogin = web.Fail(401, "login_required", "log in first")

func (g *Gateway) user(r *http.Request, as role) (id uuid.UUID, err error) {
	c, err := r.Cookie(cookies[as])
	if err != nil {
		return id, errLogin
	}
	hash := sha256.Sum256([]byte(c.Value))
	err = g.db.QueryRow(r.Context(), `SELECT user_id FROM sessions WHERE token_hash = $1 AND role = $2 AND expires_at > now()`, hash[:], as).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		err = errLogin
	}
	return id, err
}

func (g *Gateway) login(w http.ResponseWriter, r *http.Request, as role) (uuid.UUID, error) {
	id, token := uuid.New(), rand.Text()
	hash := sha256.Sum256([]byte(token))
	if _, err := g.db.Exec(r.Context(), `WITH old AS (DELETE FROM sessions WHERE expires_at < now())
		INSERT INTO sessions VALUES ($1, $2, $3, now() + $4::interval)`, hash[:], id, as, lifetime); err != nil {
		return id, err
	}
	http.SetCookie(w, &http.Cookie{Name: cookies[as], Value: token, Path: "/api/", MaxAge: int(lifetime.Seconds()),
		HttpOnly: true, Secure: g.SecureCookies, SameSite: http.SameSiteStrictMode})
	return id, nil
}

// call sends a request to a service and passes its answer on as it is.
func (g *Gateway) call(ctx context.Context, method, url, key string, body any) (int, any, error) {
	var data io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		data = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, data)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	resp, err := g.http.Do(req)
	if err != nil {
		return 0, nil, web.Fail(502, "unavailable", "a service does not answer, try again")
	}
	defer resp.Body.Close()
	answer, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil || resp.StatusCode >= 500 {
		return 0, nil, web.Fail(502, "unavailable", "a service does not answer, try again")
	}
	if len(answer) == 0 {
		return 200, struct{}{}, nil
	}
	return resp.StatusCode, json.RawMessage(answer), nil
}

func (g *Gateway) Handler() http.Handler {
	mux := http.NewServeMux()
	g.shopRoutes(mux)
	g.controlRoutes(mux)
	// For monitoring from outside: which part of the system does not work.
	parts := map[string]string{"orders": g.OrdersURL + "/healthz", "payments": g.PaymentsURL + "/ready",
		"dispatcher": g.DispatcherURL + "/healthz", "city": g.LifeURL + "/healthz"}
	mux.Handle("GET /api/health/{part}", web.Handler(func(r *http.Request) (int, any, error) {
		url, ok := parts[r.PathValue("part")]
		if !ok {
			return 0, nil, web.Fail(404, "not_found", "no such part")
		}
		status, _, err := g.call(r.Context(), "GET", url, "", nil)
		if err != nil || status != 200 {
			return 0, nil, web.Fail(503, "unavailable", "this part does not work")
		}
		return 200, map[string]bool{"ok": true}, nil
	}))
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if g.db.Ping(r.Context()) != nil {
			w.WriteHeader(503)
		}
	})
	// Other sites cannot act on behalf of our visitors.
	return http.NewCrossOriginProtection().Handler(mux)
}

type me struct {
	ID      uuid.UUID `json:"id"`
	Balance *int64    `json:"balance"` // null while payments do not answer
}

func (g *Gateway) me(ctx context.Context, id uuid.UUID) me {
	out := me{ID: id}
	// The welcome gift has a fixed reference: however often we ask, it is
	// given once, and the answer is the balance.
	if _, b, err := g.topUp(ctx, id, "welcome", 500_000); err == nil {
		out.Balance = &b
	}
	return out
}

func (g *Gateway) topUp(ctx context.Context, id uuid.UUID, reference string, amount int64) (int, int64, error) {
	var out struct {
		Balance int64 `json:"balance"`
	}
	err := g.read(ctx, "POST", g.PaymentsURL+"/customers/"+id.String()+"/topup", map[string]any{"reference": reference, "amount": amount}, &out)
	return 200, out.Balance, err
}

// read is for answers that the gateway itself needs.
func (g *Gateway) read(ctx context.Context, method, url string, body, out any) error {
	status, answer, err := g.call(ctx, method, url, "", body)
	if err != nil {
		return err
	}
	raw, ok := answer.(json.RawMessage)
	if status != 200 || !ok {
		return web.Fail(502, "unavailable", "unexpected answer of a service")
	}
	return json.Unmarshal(raw, out)
}

func (g *Gateway) shopRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/session", func(w http.ResponseWriter, r *http.Request) {
		web.Handler(func(r *http.Request) (int, any, error) {
			id, err := g.user(r, customer)
			if errors.Is(err, errLogin) {
				id, err = g.login(w, r, customer)
			}
			if err != nil {
				return 0, nil, err
			}
			return 200, g.me(r.Context(), id), nil
		}).ServeHTTP(w, r)
	})
	mux.Handle("GET /api/shops", web.Handler(func(r *http.Request) (int, any, error) {
		return g.call(r.Context(), "GET", g.OrdersURL+"/api/shops", "", nil)
	}))
	mux.Handle("GET /api/shops/{id}/products", web.Handler(func(r *http.Request) (int, any, error) {
		id, err := strconv.Atoi(r.PathValue("id"))
		if err != nil {
			return 0, nil, web.Fail(404, "not_found", "no such shop")
		}
		return g.call(r.Context(), "GET", g.OrdersURL+"/api/shops/"+strconv.Itoa(id)+"/products", "", nil)
	}))
	mux.HandleFunc("GET /api/live", func(w http.ResponseWriter, r *http.Request) {
		id, err := g.user(r, customer)
		if err != nil {
			id = uuid.Nil // the city itself is public
		}
		g.hub.serve(w, r, id, false)
	})

	own := func(fn func(r *http.Request, me uuid.UUID) (int, any, error)) web.Handler {
		return func(r *http.Request) (int, any, error) {
			id, err := g.user(r, customer)
			if err != nil {
				return 0, nil, err
			}
			return fn(r, id)
		}
	}
	mux.Handle("GET /api/orders", own(func(r *http.Request, me uuid.UUID) (int, any, error) {
		return g.call(r.Context(), "GET", g.OrdersURL+"/api/orders?customerId="+me.String(), "", nil)
	}))
	mux.Handle("POST /api/orders", own(func(r *http.Request, me uuid.UUID) (int, any, error) {
		var in struct {
			ShopID  int64             `json:"shopId"`
			Address int               `json:"address"`
			Items   []json.RawMessage `json:"items"`
		}
		if err := web.Read(r, &in); err != nil {
			return 0, nil, err
		}
		if in.Address < 1 {
			return 0, nil, web.Fail(422, "unknown_address", "choose a house")
		}
		return g.call(r.Context(), "POST", g.OrdersURL+"/api/orders", r.Header.Get("Idempotency-Key"),
			map[string]any{"customerId": me, "shopId": in.ShopID, "address": in.Address, "items": in.Items})
	}))
	mux.Handle("POST /api/orders/{id}/cancel", own(func(r *http.Request, me uuid.UUID) (int, any, error) {
		url, err := g.ownOrder(r, me)
		if err != nil {
			return 0, nil, err
		}
		return g.call(r.Context(), "POST", url+"/cancel", "", nil)
	}))
	mux.Handle("GET /api/orders/{id}/history", own(func(r *http.Request, me uuid.UUID) (int, any, error) {
		url, err := g.ownOrder(r, me)
		if err != nil {
			return 0, nil, err
		}
		return g.call(r.Context(), "GET", url+"/history", "", nil)
	}))
	mux.Handle("POST /api/topup", own(func(r *http.Request, me uuid.UUID) (int, any, error) {
		key, err := uuid.Parse(r.Header.Get("Idempotency-Key"))
		if err != nil {
			return 0, nil, web.Fail(422, "validation", "Idempotency-Key must be a UUID")
		}
		status, balance, err := g.topUp(r.Context(), me, key.String(), 300_000)
		return status, map[string]int64{"balance": balance}, err
	}))
}

// ownOrder answers "not found" for other people's orders: even their
// existence is not our business to tell.
func (g *Gateway) ownOrder(r *http.Request, me uuid.UUID) (url string, err error) {
	missing := web.Fail(404, "not_found", "no such order")
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		return "", missing
	}
	url = g.OrdersURL + "/api/orders/" + id.String()
	status, body, err := g.call(r.Context(), "GET", url, "", nil)
	if err != nil {
		return "", err
	}
	var order struct {
		CustomerID uuid.UUID `json:"customerId"`
	}
	raw, _ := body.(json.RawMessage)
	if status != 200 || json.Unmarshal(raw, &order) != nil || order.CustomerID != me {
		return "", missing
	}
	return url, nil
}

// same takes equally long for every wrong password of the right length. The
// length is no secret: setup.sh makes all of them 32 characters long.
func same(a, b string) bool {
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}
