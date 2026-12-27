package main

import (
	"context"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"kvartal/services/internal/payments"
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
	db, err := pg.Open(ctx, os.Getenv("DATABASE_URL"), payments.Migrations)
	if err != nil {
		return err
	}
	defer db.Close()
	return web.Serve(ctx, ":8001", payments.Handler(payments.New(db)))
}
