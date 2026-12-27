package main

import (
	"cmp"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"kvartal/services/internal/orders"
	"kvartal/services/internal/pg"
	"kvartal/services/internal/web"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run(ctx context.Context) error {
	window, err := time.ParseDuration(cmp.Or(os.Getenv("PAY_WINDOW"), "5m"))
	if err != nil {
		return err
	}
	db, err := pg.Open(ctx, os.Getenv("DATABASE_URL"), orders.Migrations)
	if err != nil {
		return err
	}
	defer db.Close()
	service := orders.New(db, window)
	if err := service.Seed(ctx); err != nil {
		return err
	}

	houses, err := loadHouses(cmp.Or(os.Getenv("CITY_FILE"), "/city/city.json"))
	if err != nil {
		return err
	}

	nc, err := nats.Connect(cmp.Or(os.Getenv("NATS_URL"), "nats://nats:4222"), nats.Name("orders"), nats.MaxReconnects(-1))
	if err != nil {
		return err
	}
	defer nc.Close()
	js, err := jetstream.New(nc)
	if err != nil {
		return err
	}
	if _, err := js.CreateOrUpdateStream(ctx, jetstream.StreamConfig{
		Name: "ORDERS", Subjects: []string{"orders.>"}, MaxAge: 24 * time.Hour, Duplicates: 10 * time.Minute}); err != nil {
		return err
	}

	saga := &orders.Saga{Orders: service, Workers: 8, Poll: 200 * time.Millisecond, Lease: 20 * time.Second, MaxDelay: 5 * time.Second,
		Payments: &orders.PaymentsClient{URL: cmp.Or(os.Getenv("PAYMENTS_URL"), "http://payments:8001"), HTTP: &http.Client{Timeout: 5 * time.Second}}}
	relay := &orders.Relay{Orders: service, To: orders.Stream{JS: js}, Poll: 200 * time.Millisecond}
	var background sync.WaitGroup
	defer background.Wait() // finish payments in progress before closing the database
	background.Go(func() { saga.Run(ctx) })
	background.Go(func() { relay.Run(ctx) })
	return web.Serve(ctx, ":8000", orders.Handler(service, func(address int) bool { return houses[address] }))
}

func loadHouses(path string) (map[int]bool, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var city struct {
		Houses []struct {
			ID int `json:"id"`
		} `json:"houses"`
	}
	if err := json.Unmarshal(data, &city); err != nil {
		return nil, err
	}
	known := map[int]bool{}
	for _, h := range city.Houses {
		known[h.ID] = true
	}
	return known, nil
}
