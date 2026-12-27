package main

import (
	"cmp"
	"context"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/nats-io/nats.go"

	"kvartal/services/internal/gateway"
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
	db, err := pg.Open(ctx, os.Getenv("DATABASE_URL"), gateway.Migrations)
	if err != nil {
		return err
	}
	defer db.Close()
	nc, err := nats.Connect(cmp.Or(os.Getenv("NATS_URL"), "nats://nats:4222"), nats.Name("gateway"), nats.MaxReconnects(-1))
	if err != nil {
		return err
	}
	defer nc.Close()
	hub := gateway.NewHub(ctx, func() { _ = nc.Publish("city.watched", nil) })
	// Plain subscriptions: every gateway needs every event, and only new ones.
	if _, err := nc.Subscribe("city.state", func(m *nats.Msg) { hub.City(m.Data) }); err != nil {
		return err
	}
	if _, err := nc.Subscribe("orders.*", func(m *nats.Msg) { hub.Order(m.Data) }); err != nil {
		return err
	}
	return web.Serve(ctx, ":8003", gateway.New(gateway.Config{
		OrdersURL:        cmp.Or(os.Getenv("ORDERS_URL"), "http://orders:8000"),
		PaymentsURL:      cmp.Or(os.Getenv("PAYMENTS_URL"), "http://payments:8001"),
		DispatcherURL:    cmp.Or(os.Getenv("DISPATCHER_URL"), "http://dispatcher:8002"),
		LifeURL:          cmp.Or(os.Getenv("LIFE_URL"), "http://life:8002"),
		OperatorPassword: os.Getenv("OPERATOR_PASSWORD"),
		Demo:             os.Getenv("DEMO") == "true",
		SecureCookies:    os.Getenv("SECURE_COOKIES") == "true",
	}, db, hub).Handler())
}
