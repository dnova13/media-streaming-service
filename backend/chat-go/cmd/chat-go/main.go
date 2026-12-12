// chat-go: Go + coder/websocket 채팅 게이트웨이 (contracts/chat-protocol v1)
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/coder/websocket"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"github.com/redis/go-redis/v9"

	"github.com/dnova13/media-streaming-service/backend/chat-go/internal/auth"
	"github.com/dnova13/media-streaming-service/backend/chat-go/internal/config"
	"github.com/dnova13/media-streaming-service/backend/chat-go/internal/hub"
	"github.com/dnova13/media-streaming-service/backend/chat-go/internal/limiter"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	cfg := config.Load()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	opts := []nats.Option{nats.Name(cfg.InstanceID), nats.MaxReconnects(-1), nats.RetryOnFailedConnect(true), nats.ReconnectWait(2 * time.Second)}
	if cfg.NatsUser != "" {
		opts = append(opts, nats.UserInfo(cfg.NatsUser, cfg.NatsPassword))
	}
	nc, err := nats.Connect(cfg.NatsURL, opts...)
	if err != nil {
		slog.Error("NATS 연결 실패", "err", err)
		os.Exit(1)
	}
	defer nc.Drain()
	js, err := jetstream.New(nc)
	if err != nil {
		slog.Error("JetStream 초기화 실패", "err", err)
		os.Exit(1)
	}

	rdb := redis.NewClient(&redis.Options{Addr: cfg.ValkeyAddr, Password: cfg.ValkeyPassword})
	defer rdb.Close()

	verifier := auth.NewVerifier(cfg.JWKSURL, cfg.JWTIssuer)
	go verifier.Run(ctx)

	h := hub.New(nc, js, limiter.New(rdb), cfg.BatchInterval)
	go h.RunBatcher(ctx)

	acceptOpts := &websocket.AcceptOptions{OriginPatterns: cfg.AllowedOrigins}
	if len(cfg.AllowedOrigins) == 1 && cfg.AllowedOrigins[0] == "*" {
		acceptOpts = &websocket.AcceptOptions{InsecureSkipVerify: true}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, acceptOpts)
		if err != nil {
			return
		}
		conn.SetReadLimit(8 * 1024)
		h.Serve(ctx, conn, verifier)
	})
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		if !nc.IsConnected() {
			http.Error(w, "nats disconnected", http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte("ok"))
	})
	mux.Handle("/metrics", promhttp.Handler())

	srv := &http.Server{Addr: ":" + cfg.Port, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(sctx)
	}()
	slog.Info("chat-go 시작", "port", cfg.Port, "instance", cfg.InstanceID)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		slog.Error("서버 오류", "err", err)
		os.Exit(1)
	}
}
