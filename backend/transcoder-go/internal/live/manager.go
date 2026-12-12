// Package live 는 live.started / live.ended 를 받아 방송별 FFmpeg를 관리한다.
//
// 입력: rtmp://ingest:1935/{streamPath} (MediaMTX)
// 출력: {LIVE_DIR}/{channelId}/master.m3u8 (1초 세그먼트, 로컬 디스크 → Nginx 직접 서빙)
// 녹화: 원본을 fMP4로 복사 저장 → 방송 종료 후 live-archive/{sessionId}.mp4 로 올리고 live.archived 발행
package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/config"
	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/ffmpeg"
	"github.com/dnova13/media-streaming-service/backend/transcoder-go/internal/store"
)

const (
	streamName  = "EVENTS"
	durable     = "transcoder-live"
	stopTimeout = 15 * time.Second
	keepAfter   = 30 * time.Second // 종료 후 플레이어가 마지막 세그먼트를 받을 시간
)

type Event struct {
	EventID    string `json:"eventId"`
	ChannelID  string `json:"channelId"`
	SessionID  string `json:"sessionId"`
	StreamPath string `json:"streamPath"`
}

type session struct {
	ev      Event
	cmd     *exec.Cmd
	done    chan struct{}
	archive string
}

type Manager struct {
	cfg   config.Config
	js    jetstream.JetStream
	store store.Store

	mu       sync.Mutex
	sessions map[string]*session // channelId → 진행 중 방송
}

func New(cfg config.Config, js jetstream.JetStream, st store.Store) *Manager {
	return &Manager{cfg: cfg, js: js, store: st, sessions: map[string]*session{}}
}

func (m *Manager) Run(ctx context.Context) error {
	var cons jetstream.Consumer
	for {
		var err error
		cons, err = m.js.CreateOrUpdateConsumer(ctx, streamName, jetstream.ConsumerConfig{
			Durable:        durable,
			FilterSubjects: []string{"live.started", "live.ended"},
			AckPolicy:      jetstream.AckExplicitPolicy,
			AckWait:        30 * time.Second,
			MaxDeliver:     5,
			DeliverPolicy:  jetstream.DeliverNewPolicy,
		})
		if err == nil {
			break
		}
		slog.Warn("EVENTS 스트림 대기 중 (api가 만든다)", "err", err)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(3 * time.Second):
		}
	}
	slog.Info("라이브 트랜스코더 시작", "ingest", m.cfg.IngestURL, "liveDir", m.cfg.LiveDir)

	cc, err := cons.Consume(func(msg jetstream.Msg) {
		var ev Event
		if err := json.Unmarshal(msg.Data(), &ev); err != nil || ev.ChannelID == "" {
			_ = msg.Term()
			return
		}
		switch msg.Subject() {
		case "live.started":
			if err := m.start(ctx, ev); err != nil {
				slog.Error("라이브 변환 시작 실패", "channel", ev.ChannelID, "err", err)
				_ = msg.NakWithDelay(2 * time.Second)
				return
			}
		case "live.ended":
			go m.stop(ev.ChannelID)
		}
		_ = msg.Ack()
	})
	if err != nil {
		return err
	}
	<-ctx.Done()
	cc.Stop()
	m.mu.Lock()
	ids := make([]string, 0, len(m.sessions))
	for id := range m.sessions {
		ids = append(ids, id)
	}
	m.mu.Unlock()
	for _, id := range ids {
		m.stop(id)
	}
	return nil
}

func (m *Manager) start(ctx context.Context, ev Event) error {
	m.mu.Lock()
	if s, ok := m.sessions[ev.ChannelID]; ok {
		if s.ev.SessionID == ev.SessionID {
			m.mu.Unlock()
			return nil // 중복 수신
		}
		m.mu.Unlock()
		m.stop(ev.ChannelID) // 이전 세션 정리
		m.mu.Lock()
	}
	defer m.mu.Unlock()

	outDir := filepath.Join(m.cfg.LiveDir, ev.ChannelID)
	_ = os.RemoveAll(outDir)
	for _, r := range ffmpeg.LiveLadder {
		if err := os.MkdirAll(filepath.Join(outDir, r.Name), 0o755); err != nil {
			return err
		}
	}
	archiveDir := filepath.Join(m.cfg.WorkDir, "live-archive")
	if err := os.MkdirAll(archiveDir, 0o755); err != nil {
		return err
	}
	archive := filepath.Join(archiveDir, ev.SessionID+".mp4")

	input := fmt.Sprintf("%s/%s", m.cfg.IngestURL, ev.StreamPath)
	args := ffmpeg.HLSArgs(ffmpeg.Options{
		Input:      input,
		InputArgs:  []string{"-rw_timeout", "15000000"},
		OutDir:     outDir,
		Ladder:     ffmpeg.LiveLadder,
		HasAudio:   true,
		SegmentSec: 1,
		Live:       true,
		HWAccel:    m.cfg.HWAccel,
		Preset:     "veryfast",
		// 녹화: 재인코딩 없이 원본 복사. 비정상 종료에도 읽을 수 있게 fragmented MP4
		ExtraOutput: []string{"-map", "0:v:0", "-map", "0:a:0?", "-c", "copy",
			"-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", archive},
	})
	// 라이브는 실시간 인코딩이 우선: 지연을 줄이는 튜닝
	args = append([]string{"-fflags", "nobuffer"}, args...)
	cmd := exec.Command("ffmpeg", args...)
	cmd.Stdout, cmd.Stderr = nil, os.Stderr
	if err := cmd.Start(); err != nil {
		return err
	}
	s := &session{ev: ev, cmd: cmd, done: make(chan struct{}), archive: archive}
	m.sessions[ev.ChannelID] = s
	slog.Info("라이브 변환 시작", "channel", ev.ChannelID, "session", ev.SessionID)

	go func() {
		err := cmd.Wait()
		close(s.done)
		if err != nil {
			slog.Info("라이브 FFmpeg 종료", "channel", ev.ChannelID, "err", err)
		}
		m.mu.Lock()
		if m.sessions[ev.ChannelID] == s {
			delete(m.sessions, ev.ChannelID)
		}
		m.mu.Unlock()
		m.finish(context.WithoutCancel(ctx), s, outDir)
	}()
	return nil
}

// stop 은 FFmpeg에 SIGINT를 보내 정상 종료(녹화 파일 마무리)를 유도한다.
func (m *Manager) stop(channelID string) {
	m.mu.Lock()
	s, ok := m.sessions[channelID]
	m.mu.Unlock()
	if !ok {
		return
	}
	_ = s.cmd.Process.Signal(syscall.SIGINT)
	select {
	case <-s.done:
	case <-time.After(stopTimeout):
		_ = s.cmd.Process.Kill()
		<-s.done
	}
}

// finish 는 녹화본을 올리고 live.archived 를 발행한 뒤 HLS 출력을 지운다.
func (m *Manager) finish(ctx context.Context, s *session, outDir string) {
	defer func() {
		time.Sleep(keepAfter)
		m.mu.Lock()
		defer m.mu.Unlock()
		// 그사이 같은 채널이 다시 방송을 시작했으면 새 방송의 폴더이므로 지우지 않는다
		if _, live := m.sessions[s.ev.ChannelID]; !live {
			_ = os.RemoveAll(outDir)
		}
	}()
	info, err := os.Stat(s.archive)
	if err != nil || info.Size() < 1024 {
		slog.Warn("녹화본 없음", "session", s.ev.SessionID)
		_ = os.Remove(s.archive)
		return
	}
	defer os.Remove(s.archive)
	key := "live-archive/" + s.ev.SessionID + ".mp4"
	if err := retry(ctx, 5, func() error { return m.store.PutFile(ctx, s.archive, key) }); err != nil {
		slog.Error("녹화본 업로드 실패", "session", s.ev.SessionID, "err", err)
		return
	}
	b, _ := json.Marshal(map[string]string{"channelId": s.ev.ChannelID, "sessionId": s.ev.SessionID, "sourceKey": key})
	err = retry(ctx, 5, func() error {
		pctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		_, err := m.js.Publish(pctx, "live.archived", b, jetstream.WithMsgID("archived-"+s.ev.SessionID))
		return err
	})
	if err != nil {
		slog.Error("live.archived 발행 실패", "session", s.ev.SessionID, "err", err)
		return
	}
	slog.Info("녹화본 등록 요청", "session", s.ev.SessionID, "key", key)
}

func retry(ctx context.Context, n int, fn func() error) error {
	var err error
	for i := 0; i < n; i++ {
		if err = fn(); err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return errors.Join(err, ctx.Err())
		case <-time.After(time.Duration(i+1) * 2 * time.Second):
		}
	}
	return err
}
