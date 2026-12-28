package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"syscall"
	"time"

	"agent-workbench/assistant/internal/config"
	"agent-workbench/assistant/internal/store"
	"agent-workbench/assistant/protocol"
)

func main() {
	token, dsn := config.Secret("ASSISTANT_TOKEN"), config.Secret("ASSISTANT_DATABASE_URL")
	if len(token) < 32 || strings.ContainsAny(token, " \r\n\t") || dsn == "" {
		log.Fatal("assistant credentials required")
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	startup, cancel := context.WithTimeout(ctx, 15*time.Second)
	db, err := store.Open(startup, dsn)
	cancel()
	if err != nil {
		log.Fatal("assistant database unavailable")
	}
	defer db.Close()
	addr := os.Getenv("ASSISTANT_LISTEN_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	srv := &http.Server{Addr: addr, Handler: handler(token, db.Apply), ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: time.Minute}
	done := make(chan struct{})
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
		close(done)
	}()
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
	<-done
}

var opaqueID = regexp.MustCompile("^[0-9a-f]{64}$")

func handler(token string, apply func(context.Context, protocol.Request) (protocol.Order, error)) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	mux.HandleFunc("POST "+protocol.TodayPath, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+token)) != 1 {
			w.WriteHeader(401)
			return
		}
		var req protocol.Request
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, protocol.MaxBody))
		dec.DisallowUnknownFields()
		if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || !opaqueID.MatchString(req.Owner) || req.Eligible == nil {
			w.WriteHeader(400)
			return
		}
		seen := map[string]bool{}
		for _, id := range req.Eligible {
			if !opaqueID.MatchString(id) || seen[id] {
				w.WriteHeader(400)
				return
			}
			seen[id] = true
		}
		ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
		defer cancel()
		order, err := apply(ctx, req)
		if errors.Is(err, protocol.ErrConflict) {
			w.WriteHeader(409)
			return
		}
		if err != nil {
			w.WriteHeader(503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(order)
	})
	return mux
}
