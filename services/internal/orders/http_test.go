package orders

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestOrderAPI(t *testing.T) {
	h := Handler(setup(t), func(a int) bool { return a == 7 })
	customer := uuid.NewString()
	for _, c := range []struct {
		name, key, items string
		code             int
		want             string
	}{
		{"created", "a", `[{"productId":1,"quantity":2}]`, 201, `"total":20000`},
		{"repeated", "a", `[{"productId":1,"quantity":2}]`, 200, `"total":20000`},
		{"key reused", "a", `[{"productId":1,"quantity":3}]`, 409, "key_reused"},
		{"no key", "", `[{"productId":1,"quantity":2}]`, 422, "Idempotency-Key"},
		{"shortage", "b", `[{"productId":1,"quantity":9}]`, 409, `"available":8`},
		{"empty", "c", `[]`, 422, "validation"},
		{"negative", "d", `[{"productId":1,"quantity":-1}]`, 422, "validation"},
		{"duplicate", "e", `[{"productId":1,"quantity":1},{"productId":1,"quantity":1}]`, 422, "twice"},
		{"unknown", "f", `[{"productId":77,"quantity":1}]`, 422, "unknown_product"},
	} {
		r := httptest.NewRequest("POST", "/api/orders", strings.NewReader(`{"customerId":"`+customer+`","shopId":1,"items":`+c.items+`}`))
		r.Header.Set("Idempotency-Key", c.key)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != c.code || !strings.Contains(w.Body.String(), c.want) {
			t.Errorf("%s: %d %s", c.name, w.Code, w.Body)
		}
	}
	for address, code := range map[string]int{"7": 201, "8": 422, "-1": 422} {
		r := httptest.NewRequest("POST", "/api/orders", strings.NewReader(`{"customerId":"`+customer+`","shopId":1,"address":`+address+`,"items":[{"productId":2,"quantity":1}]}`))
		r.Header.Set("Idempotency-Key", "address "+address)
		w := httptest.NewRecorder()
		if h.ServeHTTP(w, r); w.Code != code {
			t.Errorf("address %s: %d %s", address, w.Code, w.Body)
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/api/orders?customerId=00000000-0000-0000-0000-000000000000", nil))
	if w.Code != 422 {
		t.Errorf("empty customer lists everybody: %d", w.Code)
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/api/orders/"+uuid.NewString(), nil))
	if w.Code != 404 {
		t.Errorf("missing order: %d", w.Code)
	}
}
