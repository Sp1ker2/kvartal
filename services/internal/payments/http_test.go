package payments

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestLostResponseIsSafeToRepeat(t *testing.T) {
	s := setup(t)
	h := Handler(s)
	buyer, order := customer(t, s, 1000), uuid.New()
	post := func(path, body string) (int, string) {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("POST", path, strings.NewReader(body)))
		return w.Code, w.Body.String()
	}
	charge := fmt.Sprintf(`{"orderId":%q,"customerId":%q,"shopId":1,"amount":400}`, order, buyer)

	post("/outage", `{"mode":"refuse","seconds":60}`)
	if code, _ := post("/payments", charge); code != 503 {
		t.Errorf("refuse: %d", code)
	}
	wantBalance(t, s, buyer, 1000)

	post("/outage", `{"mode":"lose_response","seconds":60}`)
	if code, _ := post("/payments", charge); code != 503 {
		t.Errorf("lost response: %d", code)
	}
	wantBalance(t, s, buyer, 600)

	post("/outage", `{"mode":"refuse","seconds":0}`)
	if code, body := post("/payments", charge); code != 200 || !strings.Contains(body, "captured") {
		t.Errorf("repeat: %d %s", code, body)
	}
	wantBalance(t, s, buyer, 600)
	if code, _ := post("/payments", strings.Replace(charge, "400", "500", 1)); code != 409 {
		t.Errorf("changed amount: %d", code)
	}
	if code, _ := post("/payments", strings.Replace(charge, "400", "-5", 1)); code != 422 {
		t.Errorf("negative amount: %d", code)
	}
	wantAudit(t, s)
}
