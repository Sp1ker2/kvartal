package gateway

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"kvartal/services/internal/orders"
	"kvartal/services/internal/payments"
	"kvartal/services/internal/pg/pgtest"
)

type site struct {
	t   *testing.T
	url string
	hub *Hub
}

// newSite is the gateway with the real orders and payments services behind it.
func newSite(t *testing.T, cfg Config) *site {
	t.Parallel()
	ctx, cancel := context.WithCancel(context.Background())
	shop := orders.New(pgtest.New(t, orders.Migrations), time.Minute)
	if err := shop.Seed(ctx); err != nil {
		t.Fatal(err)
	}
	ordersAPI := httptest.NewServer(orders.Handler(shop, func(a int) bool { return a == 7 }))
	paymentsAPI := httptest.NewServer(payments.Handler(payments.New(pgtest.New(t, payments.Migrations))))
	cfg.OrdersURL, cfg.PaymentsURL, cfg.DispatcherURL, cfg.LifeURL = ordersAPI.URL, paymentsAPI.URL, "http://127.0.0.1:1", "http://127.0.0.1:1"
	hub := NewHub(ctx, func() {})
	srv := httptest.NewServer(New(cfg, pgtest.New(t, Migrations), hub).Handler())
	t.Cleanup(func() { cancel(); srv.Close(); ordersAPI.Close(); paymentsAPI.Close() })
	return &site{t, srv.URL, hub}
}

type browser struct {
	*site
	cookies []*http.Cookie
}

func (b *browser) do(method, path, body string, headers ...string) (int, string) {
	b.t.Helper()
	req, _ := http.NewRequest(method, b.url+path, strings.NewReader(body))
	for i := 0; i < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	for _, c := range b.cookies {
		req.AddCookie(c)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		b.t.Fatal(err)
	}
	defer resp.Body.Close()
	b.cookies = append(b.cookies, resp.Cookies()...)
	var raw json.RawMessage
	_ = json.NewDecoder(resp.Body).Decode(&raw)
	return resp.StatusCode, string(raw)
}

const bread = `{"shopId":1,"address":7,"items":[{"productId":101,"quantity":1}]}`

func TestGuestBuysAndNobodyElseSeesIt(t *testing.T) {
	s := newSite(t, Config{})
	alice, bob := &browser{site: s}, &browser{site: s}
	if code, _ := alice.do("POST", "/api/orders", bread, "Idempotency-Key", "k"); code != 401 {
		t.Errorf("order without login: %d", code)
	}
	for range 2 { // a reload must not give the welcome money again
		if code, body := alice.do("POST", "/api/session", ""); code != 200 || !strings.Contains(body, `"balance":500000`) {
			t.Fatalf("login: %d %s", code, body)
		}
	}
	bob.do("POST", "/api/session", "")
	code, body := alice.do("POST", "/api/orders", bread, "Idempotency-Key", "k")
	var order struct{ ID string }
	if json.Unmarshal([]byte(body), &order); code != 201 {
		t.Fatalf("order: %d %s", code, body)
	}
	for _, path := range []string{"/history", "/cancel"} {
		method := map[string]string{"/history": "GET", "/cancel": "POST"}[path]
		if code, _ := bob.do(method, "/api/orders/"+order.ID+path, ""); code != 404 {
			t.Errorf("bob got %d for %s of alice", code, path)
		}
		if code, _ := alice.do(method, "/api/orders/"+order.ID+path, ""); code != 200 {
			t.Errorf("alice got %d for own %s", code, path)
		}
	}
	if _, body := bob.do("GET", "/api/orders", ""); body != "[]" {
		t.Errorf("bob sees %s", body)
	}
	if code, body := alice.do("POST", "/api/orders", strings.Replace(bread, `{`, `{"customerId":"`+uuid.NewString()+`",`, 1), "Idempotency-Key", "x"); code != 400 {
		t.Errorf("order in the name of another customer: %d %s", code, body)
	}
}

func TestControlIsForOperators(t *testing.T) {
	s := newSite(t, Config{OperatorPassword: "secret"})
	b := &browser{site: s}
	b.do("POST", "/api/session", "")
	for _, path := range []string{"GET /api/control/state", "GET /api/control/orders", "GET /api/control/live", "POST /api/control/rush",
		"POST /api/control/break", "POST /api/control/outage", "POST /api/control/roads/1/close", "GET /api/control/orders/" + uuid.NewString() + "/history"} {
		method, path, _ := strings.Cut(path, " ")
		if code, _ := b.do(method, path, "{}"); code != 401 {
			t.Errorf("customer got %d for %s", code, path)
		}
	}
	if code, _ := b.do("POST", "/api/control/demo", ""); code != 403 {
		t.Errorf("demo login is off, got %d", code)
	}
	if code, _ := b.do("POST", "/api/control/login", `{"password":"wrong"}`); code != 401 {
		t.Errorf("wrong password: %d", code)
	}
	if code, _ := b.do("POST", "/api/control/login", `{"password":"secret"}`); code != 200 {
		t.Errorf("right password: %d", code)
	}
	// The dispatcher is not running here: the rest must still be shown.
	if code, body := b.do("GET", "/api/control/state", ""); code != 200 || !strings.Contains(body, `"verdict":"ok"`) || !strings.Contains(body, `"delivery":null`) {
		t.Errorf("state: %d %s", code, body)
	}
}

func TestHealthShowsAnOutage(t *testing.T) {
	b := &browser{site: newSite(t, Config{Demo: true})}
	b.do("POST", "/api/control/demo", "")
	want := func(part string, code int) {
		t.Helper()
		if got, body := b.do("GET", "/api/health/"+part, ""); got != code {
			t.Errorf("%s: %d %s, want %d", part, got, body, code)
		}
	}
	want("orders", 200)
	want("payments", 200)
	want("dispatcher", 503) // not running here
	want("passwords", 404)
	b.do("POST", "/api/control/outage", `{"mode":"refuse"}`)
	want("payments", 503)
	want("orders", 200)
}

func TestNoPasswordMeansNoLogin(t *testing.T) {
	b := &browser{site: newSite(t, Config{})}
	if code, _ := b.do("POST", "/api/control/login", `{"password":""}`); code != 401 {
		t.Errorf("empty password works: %d", code)
	}
}

func TestOtherSitesCannotAct(t *testing.T) {
	b := &browser{site: newSite(t, Config{Demo: true})}
	if code, _ := b.do("POST", "/api/control/demo", "", "Origin", "https://evil.example"); code != 403 {
		t.Errorf("cross-site request: %d", code)
	}
}

func TestLiveShowsOnlyOwnOrders(t *testing.T) {
	s := newSite(t, Config{})
	b := &browser{site: s}
	_, body := b.do("POST", "/api/session", "")
	var me struct{ ID uuid.UUID }
	if err := json.Unmarshal([]byte(body), &me); err != nil {
		t.Fatal(err)
	}
	s.hub.City([]byte(`{"n":1}`))
	req, _ := http.NewRequestWithContext(t.Context(), "GET", s.url+"/api/live", nil)
	req.AddCookie(b.cookies[0])
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	lines := bufio.NewScanner(resp.Body)
	next := func() string {
		for lines.Scan() {
			if data, ok := strings.CutPrefix(lines.Text(), "data: "); ok {
				return data
			}
		}
		return "closed"
	}
	if got := next(); got != `{"n":1}` {
		t.Errorf("first picture: %s", got)
	}
	s.hub.Order([]byte(`{"customerId":"` + uuid.NewString() + `","n":2}`))
	mine := `{"customerId":"` + me.ID.String() + `","n":3}`
	s.hub.Order([]byte(mine))
	if got := next(); got != mine {
		t.Errorf("got %s, want only my order", got)
	}
}

func TestSlowViewerDoesNotStopOthers(t *testing.T) {
	h := NewHub(t.Context(), func() {})
	slow := &viewer{out: make(chan []byte, 1)}
	fast := &viewer{out: make(chan []byte, 100)}
	h.viewers[slow], h.viewers[fast] = struct{}{}, struct{}{}
	for range 50 {
		h.City([]byte("{}"))
	}
	if h.count() != 1 || len(fast.out) != 50 {
		t.Errorf("%d viewers left, the fast one got %d", h.count(), len(fast.out))
	}
}

func TestVerdict(t *testing.T) {
	money := &MoneyState{OK: true, Escrow: 100}
	for want, stock := range map[string]*StockState{
		"ok":      {OK: true, HeldTotal: 100},
		"moving":  {OK: true, HeldTotal: 40, Orders: map[string]int64{"awaiting_payment": 1}},
		"broken":  {OK: true, HeldTotal: 40, Orders: map[string]int64{"paid": 1}},
		"unknown": nil,
	} {
		if got := verdict(stock, money); got != want {
			t.Errorf("got %s, want %s", got, want)
		}
	}
}
