// Package vod 는 transcode.request 를 받아 HLS 사다리를 만들고 스토리지에 올린다.
package vod

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/config"
	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/ffmpeg"
	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/store"
)

const (
	streamName = "TRANSCODE"
	durable    = "transcoder-vod"
	ackWait    = 2 * time.Minute
	maxDeliver = 3
)

type Request struct {
	EventID   string `json:"eventId"`
	VideoID   string `json:"videoId"`
	SourceKey string `json:"sourceKey"`
}

type Done struct {
	VideoID     string             `json:"videoId"`
	Status      string             `json:"status"`
	DurationSec *int               `json:"durationSec,omitempty"`
	Renditions  []ffmpeg.Rendition `json:"renditions,omitempty"`
	Error       string             `json:"error,omitempty"`
}

type Worker struct {
	cfg   config.Config
	nc    *nats.Conn
	js    jetstream.JetStream
	store store.Store
}

func New(cfg config.Config, nc *nats.Conn, js jetstream.JetStream, st store.Store) *Worker {
	return &Worker{cfg: cfg, nc: nc, js: js, store: st}
}

// Run 은 스트림이 준비될 때까지 기다린 뒤 작업을 하나씩(CONCURRENCY) 처리한다.
func (w *Worker) Run(ctx context.Context) error {
	var cons jetstream.Consumer
	for {
		var err error
		cons, err = w.js.CreateOrUpdateConsumer(ctx, streamName, jetstream.ConsumerConfig{
			Durable:       durable,
			FilterSubject: "transcode.request",
			AckPolicy:     jetstream.AckExplicitPolicy,
			AckWait:       ackWait,
			MaxDeliver:    maxDeliver,
			MaxAckPending: w.cfg.Concurrency,
		})
		if err == nil {
			break
		}
		slog.Warn("TRANSCODE 스트림 대기 중 (api가 만든다)", "err", err)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(3 * time.Second):
		}
	}
	slog.Info("VOD 트랜스코더 시작", "concurrency", w.cfg.Concurrency, "hwaccel", w.cfg.HWAccel)

	sem := make(chan struct{}, w.cfg.Concurrency)
	for ctx.Err() == nil {
		batch, err := cons.Fetch(1, jetstream.FetchMaxWait(30*time.Second))
		if err != nil {
			if errors.Is(err, context.Canceled) {
				break
			}
			slog.Warn("작업 가져오기 실패", "err", err)
			time.Sleep(time.Second)
			continue
		}
		for msg := range batch.Messages() {
			sem <- struct{}{}
			go func() {
				defer func() { <-sem }()
				w.handle(ctx, msg)
			}()
		}
	}
	return nil
}

func (w *Worker) handle(ctx context.Context, msg jetstream.Msg) {
	var req Request
	if err := json.Unmarshal(msg.Data(), &req); err != nil || req.VideoID == "" {
		slog.Error("잘못된 요청 폐기", "data", string(msg.Data()))
		_ = msg.Term()
		return
	}
	meta, _ := msg.Metadata()
	log := slog.With("videoId", req.VideoID)

	// 긴 작업 동안 재전달되지 않게 주기적으로 InProgress
	hbCtx, stopHB := context.WithCancel(ctx)
	go func() {
		t := time.NewTicker(ackWait / 3)
		defer t.Stop()
		for {
			select {
			case <-hbCtx.Done():
				return
			case <-t.C:
				_ = msg.InProgress()
			}
		}
	}()
	result, err := w.transcode(ctx, req, log)
	stopHB()

	if err != nil {
		lastTry := meta != nil && meta.NumDelivered >= maxDeliver
		log.Error("변환 실패", "err", err, "attempt", deliveredOf(meta), "final", lastTry)
		if ctx.Err() != nil {
			_ = msg.Nak() // 종료 중: 다른 인스턴스가 다시 처리
			return
		}
		if !lastTry {
			_ = msg.NakWithDelay(30 * time.Second)
			return
		}
		result = Done{VideoID: req.VideoID, Status: "FAILED", Error: truncate(err.Error(), 900)}
	}
	if err := w.publishDone(ctx, req, result); err != nil {
		log.Error("transcode.done 발행 실패 → 재시도", "err", err)
		_ = msg.NakWithDelay(10 * time.Second)
		return
	}
	_ = msg.Ack()
	log.Info("변환 끝", "status", result.Status)
}

func (w *Worker) transcode(ctx context.Context, req Request, log *slog.Logger) (Done, error) {
	work := filepath.Join(w.cfg.WorkDir, req.VideoID)
	_ = os.RemoveAll(work)
	if err := os.MkdirAll(work, 0o755); err != nil {
		return Done{}, err
	}
	defer os.RemoveAll(work)

	src, cleanup, err := w.store.Fetch(ctx, req.SourceKey, work)
	if err != nil {
		return Done{}, fmt.Errorf("원본 읽기 실패: %w", err)
	}
	defer cleanup()

	probe, err := ffmpeg.ProbeFile(ctx, src)
	if err != nil {
		return Done{}, err
	}
	ladder := ffmpeg.SelectLadder(ffmpeg.VODLadder, probe.Height)
	log.Info("변환 시작", "duration", probe.DurationSec, "height", probe.Height, "renditions", len(ladder))

	out := filepath.Join(work, "out")
	for _, r := range ladder {
		if err := os.MkdirAll(filepath.Join(out, r.Name), 0o755); err != nil {
			return Done{}, err
		}
	}
	lastPct := -1
	args := ffmpeg.HLSArgs(ffmpeg.Options{
		Input: src, OutDir: out, Ladder: ladder, HasAudio: probe.HasAudio,
		SegmentSec: 4, HWAccel: w.cfg.HWAccel, Preset: w.cfg.Preset,
	})
	err = ffmpeg.Run(ctx, args, func(sec float64) {
		if probe.DurationSec <= 0 {
			return
		}
		pct := int(math.Min(95, sec/probe.DurationSec*95)) // 업로드 몫으로 5% 남김
		if pct >= lastPct+5 {
			lastPct = pct
			w.progress(req.VideoID, pct)
		}
	})
	if err != nil {
		return Done{}, err
	}

	thumbs := filepath.Join(out, "thumbs")
	if err := os.MkdirAll(thumbs, 0o755); err != nil {
		return Done{}, err
	}
	if err := ffmpeg.Thumbnail(ctx, src, filepath.Join(thumbs, "poster.jpg"), probe.DurationSec); err != nil {
		log.Warn("썸네일 실패 (계속 진행)", "err", err)
	}

	prefix := "vod/" + req.VideoID + "/"
	_ = w.store.DeletePrefix(ctx, prefix) // 재시도 시 이전 결과 제거
	if err := w.store.PutDir(ctx, out, prefix); err != nil {
		return Done{}, fmt.Errorf("결과 업로드 실패: %w", err)
	}
	w.progress(req.VideoID, 100)
	dur := int(math.Round(probe.DurationSec))
	return Done{VideoID: req.VideoID, Status: "READY", DurationSec: &dur, Renditions: ladder}, nil
}

func (w *Worker) progress(videoID string, pct int) {
	b, _ := json.Marshal(map[string]any{"videoId": videoID, "percent": pct})
	_ = w.nc.Publish("transcode.progress", b)
}

func (w *Worker) publishDone(ctx context.Context, req Request, d Done) error {
	b, _ := json.Marshal(d)
	pctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	// 같은 요청의 결과는 한 번만 (중복 제거 창 안에서)
	_, err := w.js.Publish(pctx, "transcode.done", b, jetstream.WithMsgID("done-"+req.VideoID+"-"+req.EventID))
	return err
}

func deliveredOf(m *jetstream.MsgMetadata) uint64 {
	if m == nil {
		return 0
	}
	return m.NumDelivered
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}
