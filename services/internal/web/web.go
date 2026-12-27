// Package web has the small HTTP layer shared by the services.
package web

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"
)

// Error is safe to show to the client. Any other error becomes a plain 500.
type Error struct {
	Status  int    `json:"-"`
	Code    string `json:"code"`
	Message string `json:"message"`
	Details any    `json:"details,omitempty"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func Fail(status int, code, message string) *Error {
	return &Error{Status: status, Code: code, Message: message}
}

// Handler returns the status and body of a successful response, or an error.
type Handler func(r *http.Request) (status int, body any, err error)

func (h Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	status, body, err := h(r)
	if err != nil {
		var e *Error
		if !errors.As(err, &e) {
			if r.Context().Err() == nil {
				slog.Error("request failed", "method", r.Method, "path", r.URL.Path, "err", err)
			}
			e = Fail(http.StatusInternalServerError, "internal", "internal error")
		}
		status, body = e.Status, map[string]any{"error": e}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// Read decodes a JSON body strictly.
func Read(r *http.Request, dst any) error {
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 64<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return Fail(http.StatusBadRequest, "bad_json", "malformed request body")
	}
	return nil
}

// Serve runs until ctx is cancelled, then lets active requests finish.
func Serve(ctx context.Context, addr string, h http.Handler) error {
	srv := &http.Server{Addr: addr, Handler: h, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 2 * time.Minute}
	failed := make(chan error, 1)
	go func() { failed <- srv.ListenAndServe() }()
	slog.Info("listening", "addr", addr)
	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}
	stop, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return srv.Shutdown(stop)
}
