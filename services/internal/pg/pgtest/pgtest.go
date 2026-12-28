// Package pgtest gives every test its own empty database.
package pgtest

import (
	"context"
	"fmt"
	"io/fs"
	"math/rand/v2"
	"net/url"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"kvartal/services/internal/pg"
)

// New skips the test unless TEST_DATABASE_URL points to a PostgreSQL server.
func New(t testing.TB, migrations fs.FS) *pgxpool.Pool {
	t.Helper()
	server := os.Getenv("TEST_DATABASE_URL")
	if server == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	exec := func(sql string) {
		conn, err := pgx.Connect(ctx, server)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close(ctx)
		if _, err := conn.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	name := fmt.Sprintf("test_%d", rand.Uint64())
	exec("CREATE DATABASE " + name)
	u, err := url.Parse(server)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	pool, err := pg.Open(ctx, u.String(), migrations)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		exec("DROP DATABASE " + name + " WITH (FORCE)")
	})
	return pool
}
