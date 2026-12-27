// Package orders owns the catalog, the stock and the life of an order.
package orders

import (
	"cmp"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/*.sql
var Migrations embed.FS

type Status string

const (
	AwaitingPayment Status = "awaiting_payment" // stock is reserved
	Paid            Status = "paid"
	Delivering      Status = "delivering" // a courier has the goods; too late to cancel
	Delivered       Status = "delivered"  // the shop has yet to be paid
	Completed       Status = "completed"
	Cancelling      Status = "cancelling" // making sure that no money is kept
	Cancelled       Status = "cancelled"
)

// transitions is the whole life of an order. Nothing else may happen to it.
var transitions = map[Status][]Status{
	AwaitingPayment: {Paid, Cancelling, Cancelled}, // Cancelled directly only if payment was declined
	Paid:            {Cancelling, Delivering},
	Delivering:      {Delivered},
	Delivered:       {Completed},
	Cancelling:      {Cancelled},
}

func (s Status) can(to Status) bool { return slices.Contains(transitions[s], to) }

var (
	ErrNotFound   = errors.New("no such order")
	ErrTransition = errors.New("order is already in another state")
	ErrKeyReused  = errors.New("idempotency key was used for another order")
	ErrProduct    = errors.New("no such product in this shop")
)

// ShortageError lists everything that is missing, not only the first product.
type ShortageError struct{ Items []Shortage }

type Shortage struct {
	ProductID int64 `json:"productId"`
	Requested int64 `json:"requested"`
	Available int64 `json:"available"`
}

func (e *ShortageError) Error() string { return fmt.Sprintf("not enough stock: %+v", e.Items) }

type ItemRequest struct {
	ProductID int64 `json:"productId"`
	Quantity  int64 `json:"quantity"`
}

type Request struct {
	CustomerID uuid.UUID     `json:"customerId"`
	ShopID     int64         `json:"shopId"`
	Address    int           `json:"address"` // 0 means self-pickup
	Items      []ItemRequest `json:"items"`
}

type Item struct {
	ProductID int64  `json:"productId"`
	Name      string `json:"name"`
	Price     int64  `json:"price"`
	Quantity  int64  `json:"quantity"`
}

type Order struct {
	ID         uuid.UUID `json:"id"`
	CustomerID uuid.UUID `json:"customerId"`
	ShopID     int64     `json:"shopId"`
	Address    int       `json:"address"`
	Total      int64     `json:"total"`
	Status     Status    `json:"status"`
	Reason     string    `json:"reason"`
	Version    int       `json:"version"`
	PayUntil   time.Time `json:"payUntil"`
	CreatedAt  time.Time `json:"createdAt"`
	Items      []Item    `json:"items"`

	stock    string
	attempts int
}

type Service struct {
	db        *pgxpool.Pool
	payWindow time.Duration
}

func New(db *pgxpool.Pool, payWindow time.Duration) *Service { return &Service{db, payWindow} }

// Place reserves the stock and creates an order, all or nothing. Repeating the
// call with the same key returns the first order.
func (s *Service) Place(ctx context.Context, key string, req Request) (order Order, created bool, err error) {
	// Everybody locks products in the same order, so orders cannot deadlock.
	items := slices.Clone(req.Items)
	slices.SortFunc(items, func(a, b ItemRequest) int { return cmp.Compare(a.ProductID, b.ProductID) })
	normalized, err := json.Marshal(Request{req.CustomerID, req.ShopID, req.Address, items})
	if err != nil {
		return order, false, err
	}
	hash := sha256.Sum256(normalized)

	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		id := uuid.New()
		// A concurrent request with the same key waits here for our commit.
		tag, err := tx.Exec(ctx, `INSERT INTO orders (id, customer_id, shop_id, total, status, idempotency_key, request_hash, pay_until, address)
			SELECT $1, $2, id, 0, 'awaiting_payment', $4, $5, now() + $6::interval, $7 FROM shops WHERE id = $3
			ON CONFLICT (customer_id, idempotency_key) DO NOTHING`, id, req.CustomerID, req.ShopID, key, hash[:], s.payWindow, req.Address)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			var same bool
			err := tx.QueryRow(ctx, `SELECT id, request_hash = $3 FROM orders WHERE customer_id = $1 AND idempotency_key = $2`,
				req.CustomerID, key, hash[:]).Scan(&id, &same)
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrProduct // no conflict, so it is the shop that does not exist
			}
			if err == nil && !same {
				err = ErrKeyReused
			}
			if err != nil {
				return err
			}
			order, err = get(ctx, tx, id, false)
			return err
		}

		var total int64
		var missing []Shortage
		for _, it := range items {
			got := Item{ProductID: it.ProductID, Quantity: it.Quantity}
			// The condition and the change are one statement: there is no gap
			// in which another buyer could take the same item.
			err := tx.QueryRow(ctx, `UPDATE products SET reserved = reserved + $3
				WHERE id = $1 AND shop_id = $2 AND on_hand - reserved >= $3 RETURNING name, price`,
				it.ProductID, req.ShopID, it.Quantity).Scan(&got.Name, &got.Price)
			if errors.Is(err, pgx.ErrNoRows) {
				lack := Shortage{ProductID: it.ProductID, Requested: it.Quantity}
				err = tx.QueryRow(ctx, `SELECT on_hand - reserved FROM products WHERE id = $1 AND shop_id = $2`, it.ProductID, req.ShopID).Scan(&lack.Available)
				if errors.Is(err, pgx.ErrNoRows) {
					return ErrProduct
				}
				missing = append(missing, lack)
			}
			if err != nil {
				return err
			}
			if missing != nil {
				continue
			}
			if _, err := tx.Exec(ctx, `INSERT INTO order_items (order_id, product_id, name, price, quantity) VALUES ($1, $2, $3, $4, $5)`,
				id, got.ProductID, got.Name, got.Price, got.Quantity); err != nil {
				return err
			}
			total += got.Price * got.Quantity
		}
		if missing != nil {
			return &ShortageError{missing} // rolls back the order and all reservations
		}
		if _, err := tx.Exec(ctx, `UPDATE orders SET total = $2 WHERE id = $1`, id, total); err != nil {
			return err
		}
		if order, err = get(ctx, tx, id, false); err != nil {
			return err
		}
		created = true
		return record(ctx, tx, order)
	})
	return order, created && err == nil, err
}

// Cancel starts cancellation. Repeating it is harmless.
func (s *Service) Cancel(ctx context.Context, id uuid.UUID, reason string) (Order, error) {
	order, err := s.move(ctx, id, Cancelling, reason)
	if errors.Is(err, ErrTransition) && (order.Status == Cancelling || order.Status == Cancelled) {
		return order, nil
	}
	return order, err
}

// PickUp and Deliver are reported by the dispatcher. Both may be repeated: the
// answer always has the current state of the order. PickUp loses to a
// cancellation made a moment earlier, and wins against one made later.
func (s *Service) PickUp(ctx context.Context, id uuid.UUID) (Order, error) {
	return s.reach(ctx, id, Delivering, Delivered, Completed)
}

func (s *Service) Deliver(ctx context.Context, id uuid.UUID) (Order, error) {
	return s.reach(ctx, id, Delivered, Completed)
}

func (s *Service) reach(ctx context.Context, id uuid.UUID, to Status, later ...Status) (Order, error) {
	order, err := s.move(ctx, id, to, "")
	if errors.Is(err, ErrTransition) && (order.Status == to || slices.Contains(later, order.Status)) {
		return order, nil
	}
	return order, err
}

// move is the only way to change the status. Status, stock, history and the
// outgoing event change together or not at all.
func (s *Service) move(ctx context.Context, id uuid.UUID, to Status, reason string) (order Order, err error) {
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var err error
		if order, err = get(ctx, tx, id, true); err != nil {
			return err
		}
		if !order.Status.can(to) {
			return ErrTransition
		}
		if err := moveStock(ctx, tx, &order, to); err != nil {
			return err
		}
		order.Status, order.Version = to, order.Version+1
		if reason != "" {
			order.Reason = reason
		}
		if _, err := tx.Exec(ctx, `UPDATE orders SET status = $2, reason = $3, version = $4, stock = $5,
			attempts = 0, next_attempt_at = now(), updated_at = now() WHERE id = $1`,
			id, order.Status, order.Reason, order.Version, order.stock); err != nil {
			return err
		}
		return record(ctx, tx, order)
	})
	return order, err
}

func moveStock(ctx context.Context, tx pgx.Tx, o *Order, to Status) error {
	var sql string
	switch {
	case to == Paid:
		sql, o.stock = `on_hand = on_hand - $2, reserved = reserved - $2`, "sold"
	case to == Cancelled && o.stock == "reserved":
		sql, o.stock = `reserved = reserved - $2`, "returned"
	case to == Cancelled && o.stock == "sold":
		sql, o.stock = `on_hand = on_hand + $2`, "returned"
	default:
		return nil
	}
	for _, it := range o.Items { // sorted by product, see Place
		if _, err := tx.Exec(ctx, `UPDATE products SET `+sql+` WHERE id = $1`, it.ProductID, it.Quantity); err != nil {
			return err
		}
	}
	return nil
}

// Event is what other services learn about an order.
type Event struct {
	OrderID    uuid.UUID `json:"orderId"`
	CustomerID uuid.UUID `json:"customerId"`
	ShopID     int64     `json:"shopId"`
	Address    int       `json:"address"`
	Total      int64     `json:"total"`
	Status     Status    `json:"status"`
	Reason     string    `json:"reason"`
	Version    int       `json:"version"`
	At         time.Time `json:"at"`
}

func record(ctx context.Context, tx pgx.Tx, o Order) error {
	if _, err := tx.Exec(ctx, `INSERT INTO order_events (order_id, version, status, reason) VALUES ($1, $2, $3, $4)`,
		o.ID, o.Version, o.Status, o.Reason); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO outbox (subject, payload) VALUES ($1, $2)`, "orders."+string(o.Status),
		Event{o.ID, o.CustomerID, o.ShopID, o.Address, o.Total, o.Status, o.Reason, o.Version, time.Now().UTC()})
	return err
}

type querier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

func get(ctx context.Context, q querier, id uuid.UUID, lock bool) (o Order, err error) {
	sql := `SELECT id, customer_id, shop_id, address, total, status, reason, version, pay_until, created_at, stock, attempts FROM orders WHERE id = $1`
	if lock {
		sql += ` FOR UPDATE`
	}
	err = q.QueryRow(ctx, sql, id).Scan(&o.ID, &o.CustomerID, &o.ShopID, &o.Address, &o.Total, &o.Status, &o.Reason, &o.Version,
		&o.PayUntil, &o.CreatedAt, &o.stock, &o.attempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return o, ErrNotFound
	}
	if err != nil {
		return o, err
	}
	rows, _ := q.Query(ctx, `SELECT product_id, name, price, quantity FROM order_items WHERE order_id = $1 ORDER BY product_id`, id)
	o.Items, err = pgx.CollectRows(rows, pgx.RowToStructByPos[Item])
	return o, err
}

func (s *Service) Get(ctx context.Context, id uuid.UUID) (Order, error) {
	return get(ctx, s.db, id, false)
}

// List returns the latest orders, of one customer or of everybody.
func (s *Service) List(ctx context.Context, customer uuid.UUID, limit int) ([]Order, error) {
	rows, _ := s.db.Query(ctx, `SELECT o.id, o.customer_id, o.shop_id, o.address, o.total, o.status, o.reason, o.version, o.pay_until, o.created_at,
			(SELECT jsonb_agg(jsonb_build_object('productId', i.product_id, 'name', i.name, 'price', i.price, 'quantity', i.quantity) ORDER BY i.product_id)
			 FROM order_items i WHERE i.order_id = o.id)
		FROM orders o WHERE $1 OR o.customer_id = $2 ORDER BY o.created_at DESC LIMIT $3`, customer == uuid.Nil, customer, limit)
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (o Order, err error) {
		err = row.Scan(&o.ID, &o.CustomerID, &o.ShopID, &o.Address, &o.Total, &o.Status, &o.Reason, &o.Version, &o.PayUntil, &o.CreatedAt, &o.Items)
		return o, err
	})
}

type HistoryEntry struct {
	Version int       `json:"version"`
	Status  Status    `json:"status"`
	Reason  string    `json:"reason"`
	At      time.Time `json:"at"`
}

func (s *Service) History(ctx context.Context, id uuid.UUID) ([]HistoryEntry, error) {
	rows, _ := s.db.Query(ctx, `SELECT version, status, reason, at FROM order_events WHERE order_id = $1 ORDER BY version`, id)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[HistoryEntry])
}

type Shop struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

func (s *Service) Shops(ctx context.Context) ([]Shop, error) {
	rows, _ := s.db.Query(ctx, `SELECT id, name FROM shops ORDER BY id`)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Shop])
}

// Restock is a delivery from the supplier: every product of every shop gets
// enough to have at least the given number on the shelf.
func (s *Service) Restock(ctx context.Context, atLeast int64) (products int64, err error) {
	tag, err := s.db.Exec(ctx, `UPDATE products p SET received = received + d.n, on_hand = on_hand + d.n
		FROM (SELECT id, $1 - (on_hand - reserved) AS n FROM products WHERE on_hand - reserved < $1 ORDER BY id FOR UPDATE) d WHERE p.id = d.id`, atLeast)
	return tag.RowsAffected(), err
}

type Product struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Price     int64  `json:"price"`
	Available int64  `json:"available"`
}

func (s *Service) Products(ctx context.Context, shopID int64) ([]Product, error) {
	rows, _ := s.db.Query(ctx, `SELECT id, name, price, on_hand - reserved FROM products WHERE shop_id = $1 ORDER BY id`, shopID)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Product])
}

// Audit recomputes the stock from orders and compares it with the counters.
type Audit struct {
	OK            bool             `json:"ok"`
	WrongProducts int64            `json:"wrongProducts"`
	HeldTotal     int64            `json:"heldTotal"`    // paid, shop not yet; must equal the escrow of payments
	SettledTotal  int64            `json:"settledTotal"` // shop is paid; must equal the settled total of payments
	Orders        map[Status]int64 `json:"orders"`
	Unsent        int64            `json:"unsentEvents"`
}

func (s *Service) Audit(ctx context.Context) (a Audit, err error) {
	err = s.db.QueryRow(ctx, `
		WITH used AS (
			SELECT i.product_id,
			       coalesce(sum(i.quantity) FILTER (WHERE o.stock = 'reserved'), 0) AS reserved,
			       coalesce(sum(i.quantity) FILTER (WHERE o.stock = 'sold'), 0)     AS sold
			FROM order_items i JOIN orders o ON o.id = i.order_id GROUP BY 1)
		SELECT (SELECT count(*) FROM products p LEFT JOIN used u ON u.product_id = p.id
		        WHERE p.reserved <> coalesce(u.reserved, 0) OR p.received - p.on_hand <> coalesce(u.sold, 0)),
		       (SELECT coalesce(sum(total), 0)::bigint FROM orders WHERE status IN ('paid', 'delivering', 'delivered')),
		       (SELECT coalesce(sum(total), 0)::bigint FROM orders WHERE status = 'completed'),
		       (SELECT coalesce(jsonb_object_agg(status, n), '{}') FROM (SELECT status, count(*) AS n FROM orders GROUP BY 1) s),
		       (SELECT count(*) FROM outbox)`).Scan(&a.WrongProducts, &a.HeldTotal, &a.SettledTotal, &a.Orders, &a.Unsent)
	a.OK = err == nil && a.WrongProducts == 0
	return a, err
}
