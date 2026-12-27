package orders

import (
	"errors"
	"net/http"
	"slices"
	"strconv"

	"github.com/google/uuid"

	"kvartal/services/internal/web"
)

// Handler is an internal API: the gateway checks who is asking. known tells
// whether a delivery address exists.
func Handler(s *Service, known func(address int) bool) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /api/shops", web.Handler(func(r *http.Request) (int, any, error) {
		shops, err := s.Shops(r.Context())
		return 200, shops, err
	}))
	mux.Handle("GET /api/shops/{id}/products", web.Handler(func(r *http.Request) (int, any, error) {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil {
			return 0, nil, web.Fail(404, "not_found", "no such shop")
		}
		products, err := s.Products(r.Context(), id)
		return 200, products, err
	}))
	mux.Handle("POST /api/orders", web.Handler(func(r *http.Request) (int, any, error) {
		key := r.Header.Get("Idempotency-Key")
		var req Request
		if err := web.Read(r, &req); err != nil {
			return 0, nil, err
		}
		if err := validate(key, req); err != nil {
			return 0, nil, err
		}
		if req.Address != 0 && !known(req.Address) {
			return 0, nil, web.Fail(422, "unknown_address", "no such address")
		}
		order, created, err := s.Place(r.Context(), key, req)
		if err != nil {
			return 0, nil, translate(err)
		}
		if created {
			return 201, order, nil
		}
		return 200, order, nil
	}))
	mux.Handle("GET /api/orders", web.Handler(func(r *http.Request) (int, any, error) {
		var customer uuid.UUID
		if q := r.URL.Query().Get("customerId"); q != "" {
			var err error
			if customer, err = uuid.Parse(q); err != nil || customer == uuid.Nil {
				return 0, nil, web.Fail(422, "validation", "bad customerId") // must not mean "everybody"
			}
		}
		orders, err := s.List(r.Context(), customer, 50)
		return 200, orders, err
	}))
	mux.Handle("POST /api/restock", web.Handler(func(r *http.Request) (int, any, error) {
		n, err := s.Restock(r.Context(), 500)
		return 200, map[string]int64{"products": n}, err
	}))
	withID := func(fn func(r *http.Request, id uuid.UUID) (any, error)) web.Handler {
		return func(r *http.Request) (int, any, error) {
			id, err := uuid.Parse(r.PathValue("id"))
			if err != nil {
				return 0, nil, translate(ErrNotFound)
			}
			body, err := fn(r, id)
			return 200, body, translate(err)
		}
	}
	mux.Handle("GET /api/orders/{id}", withID(func(r *http.Request, id uuid.UUID) (any, error) {
		return s.Get(r.Context(), id)
	}))
	mux.Handle("GET /api/orders/{id}/history", withID(func(r *http.Request, id uuid.UUID) (any, error) {
		return s.History(r.Context(), id)
	}))
	mux.Handle("POST /api/orders/{id}/cancel", withID(func(r *http.Request, id uuid.UUID) (any, error) {
		return s.Cancel(r.Context(), id, "customer")
	}))
	mux.Handle("POST /api/orders/{id}/pickup", withID(func(r *http.Request, id uuid.UUID) (any, error) {
		return s.PickUp(r.Context(), id)
	}))
	mux.Handle("POST /api/orders/{id}/deliver", withID(func(r *http.Request, id uuid.UUID) (any, error) {
		return s.Deliver(r.Context(), id)
	}))
	mux.Handle("GET /api/audit", web.Handler(func(r *http.Request) (int, any, error) {
		a, err := s.Audit(r.Context())
		return 200, a, err
	}))
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if s.db.Ping(r.Context()) != nil {
			w.WriteHeader(503)
		}
	})
	return mux
}

func validate(key string, req Request) error {
	bad := func(msg string) error { return web.Fail(422, "validation", msg) }
	if key == "" || len(key) > 100 {
		return bad("Idempotency-Key header is required, up to 100 characters")
	}
	if req.CustomerID == uuid.Nil {
		return bad("customerId is required")
	}
	if len(req.Items) == 0 || len(req.Items) > 50 {
		return bad("an order has 1 to 50 products")
	}
	for i, it := range req.Items {
		if it.Quantity < 1 || it.Quantity > 100 {
			return bad("quantity is 1 to 100")
		}
		if slices.ContainsFunc(req.Items[:i], func(o ItemRequest) bool { return o.ProductID == it.ProductID }) {
			return bad("the same product is listed twice")
		}
	}
	return nil
}

func translate(err error) error {
	var shortage *ShortageError
	switch {
	case errors.As(err, &shortage):
		e := web.Fail(409, "out_of_stock", "some products are not available")
		e.Details = shortage.Items
		return e
	case errors.Is(err, ErrNotFound):
		return web.Fail(404, "not_found", err.Error())
	case errors.Is(err, ErrProduct):
		return web.Fail(422, "unknown_product", err.Error())
	case errors.Is(err, ErrKeyReused):
		return web.Fail(409, "key_reused", err.Error())
	case errors.Is(err, ErrTransition):
		return web.Fail(409, "wrong_status", err.Error())
	}
	return err
}
