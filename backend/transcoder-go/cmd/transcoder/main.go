// transcoder: Go + FFmpeg. MODE=vod (업로드 영상 변환) | MODE=live (방송 실시간 변환)
package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/config"
	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/live"
	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/store"
	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/vod"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	cfg := config.Load()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	opts := []nats.Option{nats.Name("transcoder-" + cfg.Mode), nats.MaxReconnects(-1), nats.RetryOnFailedConnect(true), nats.ReconnectWait(2 * time.Second)}
	if cfg.NatsUser != "" {
		opts = append(opts, nats.UserInfo(cfg.NatsUser, cfg.NatsPassword))
	}
	nc, err := nats.Connect(cfg.NatsURL, opts...)
	if err != nil {
		fatal("NATS 연결 실패", err)
	}
	defer nc.Drain()
	js, err := jetstream.New(nc)
	if err != nil {
		fatal("JetStream 초기화 실패", err)
	}
	st, err := store.New(cfg)
	if err != nil {
		fatal("스토리지 초기화 실패", err)
	}

	// 상태 확인용 HTTP (Docker healthcheck)
	go func() {
		mux := http.NewServeMux()
		mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
			if !nc.IsConnected() {
				http.Error(w, "nats disconnected", http.StatusServiceUnavailable)
				return
			}
			_, _ = w.Write([]byte("ok"))
		})
		_ = (&http.Server{Addr: ":8090", Handler: mux, ReadHeaderTimeout: 5 * time.Second}).ListenAndServe()
	}()

	switch cfg.Mode {
	case "vod":
		err = vod.New(cfg, nc, js, st).Run(ctx)
	case "live":
		err = live.New(cfg, js, st).Run(ctx)
	default:
		fatal("MODE는 vod 또는 live", nil)
	}
	if err != nil && ctx.Err() == nil {
		fatal("실행 오류", err)
	}
}

func fatal(msg string, err error) {
	slog.Error(msg, "err", err)
	os.Exit(1)
}
