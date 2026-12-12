// Package hub 는 방(room)과 연결을 관리하고 NATS와 메시지를 주고받는다.
//
// 상태를 갖지 않는 게이트웨이: 방 메시지 분배는 NATS(chat.room.*), 관리 명령은 chat.control.*,
// 밴·도배 상태는 Valkey에 있으므로 chat-go와 chat-nest를 동시에 띄워도 같은 방에서 대화할 수 있다.
package hub

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"

	"github.com/dnova13/media-streaming-service/backend/chat-go/internal/limiter"
	"github.com/dnova13/media-streaming-service/backend/chat-go/internal/protocol"
)

var (
	metricConnections = promauto.NewGauge(prometheus.GaugeOpts{Name: "chat_connections", Help: "현재 WebSocket 연결 수"})
	metricRooms       = promauto.NewGauge(prometheus.GaugeOpts{Name: "chat_rooms", Help: "이 서버에 구독 중인 방 수"})
	metricSent        = promauto.NewCounter(prometheus.CounterOpts{Name: "chat_messages_sent_total", Help: "사용자가 보낸 메시지 수"})
	metricDelivered   = promauto.NewCounter(prometheus.CounterOpts{Name: "chat_batches_delivered_total", Help: "연결에 전달한 배치 수"})
)

type room struct {
	name    string
	members map[*Client]struct{}
	subs    []*nats.Subscription
	pending []protocol.ChatMessage
}

type Hub struct {
	nc       *nats.Conn
	js       jetstream.JetStream
	limiter  *limiter.Limiter
	interval time.Duration

	mu    sync.Mutex
	rooms map[string]*room
}

func New(nc *nats.Conn, js jetstream.JetStream, lim *limiter.Limiter, interval time.Duration) *Hub {
	return &Hub{nc: nc, js: js, limiter: lim, interval: interval, rooms: map[string]*room{}}
}

// RunBatcher 는 interval마다 방별로 쌓인 메시지를 chat.batch 하나로 묶어 보낸다.
func (h *Hub) RunBatcher(ctx context.Context) {
	t := time.NewTicker(h.interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			h.flush()
		}
	}
}

func (h *Hub) flush() {
	type job struct {
		room    string
		msgs    []protocol.ChatMessage
		members []*Client
	}
	var jobs []job
	h.mu.Lock()
	for name, r := range h.rooms {
		if len(r.pending) == 0 {
			continue
		}
		members := make([]*Client, 0, len(r.members))
		for c := range r.members {
			members = append(members, c)
		}
		jobs = append(jobs, job{name, r.pending, members})
		r.pending = nil
	}
	h.mu.Unlock()

	for _, j := range jobs {
		for start := 0; start < len(j.msgs); start += protocol.MaxBatchSize {
			end := min(start+protocol.MaxBatchSize, len(j.msgs))
			frame := protocol.Encode(protocol.TypeChatBatch, j.room, "", protocol.BatchData{Messages: j.msgs[start:end]})
			for _, c := range j.members { // 직렬화는 한 번, 전달은 여러 번
				c.Enqueue(frame)
			}
			metricDelivered.Add(float64(len(j.members)))
		}
	}
}

// Join 은 방에 연결을 추가한다. 이 서버에서 첫 입장이면 NATS를 구독한다.
func (h *Hub) Join(c *Client, name string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	r, ok := h.rooms[name]
	if !ok {
		r = &room{name: name, members: map[*Client]struct{}{}}
		s1, err := h.nc.Subscribe("chat.room."+name, func(m *nats.Msg) { h.onRoomMessage(name, m.Data) })
		if err != nil {
			return err
		}
		s2, err := h.nc.Subscribe("chat.control."+name, func(m *nats.Msg) { h.onControl(name, m.Data) })
		if err != nil {
			_ = s1.Unsubscribe()
			return err
		}
		r.subs = []*nats.Subscription{s1, s2}
		h.rooms[name] = r
		metricRooms.Inc()
	}
	r.members[c] = struct{}{}
	return nil
}

// WaitSubscribed 는 NATS 서버가 앞서 보낸 구독을 처리할 때까지 기다린다.
// 이 확인 없이 room.joined를 보내면 입장 직후의 메시지를 놓칠 수 있다.
// NATS가 끊긴 동안에도 입장은 허용한다 (재연결되면 구독이 복구된다).
func (h *Hub) WaitSubscribed(name string) {
	if err := h.nc.FlushTimeout(subscribeTimeout); err != nil {
		slog.Warn("NATS 구독 확인 실패", "room", name, "err", err)
	}
}

func (h *Hub) Leave(c *Client, name string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r, ok := h.rooms[name]
	if !ok {
		return
	}
	delete(r.members, c)
	if len(r.members) == 0 {
		for _, s := range r.subs {
			_ = s.Unsubscribe()
		}
		delete(h.rooms, name)
		metricRooms.Dec()
	}
}

// Send 는 검증 후 NATS로 발행한다. 실패하면 에러 코드를 돌려준다.
func (h *Hub) Send(ctx context.Context, c *Client, roomName, text string) (string, string) {
	if c.user == nil {
		return protocol.ErrUnauthorized, "로그인한 사용자만 채팅할 수 있습니다"
	}
	if !c.InRoom(roomName) {
		return protocol.ErrNotJoined, "먼저 방에 입장하세요"
	}
	clean, ok := protocol.NormalizeText(text)
	if !ok {
		return protocol.ErrBadRequest, "메시지는 1~300자여야 합니다"
	}
	code, err := h.limiter.Check(ctx, roomName, c.user.ID)
	if err != nil {
		slog.Error("Valkey 검사 실패", "err", err)
		return protocol.ErrInternal, "잠시 후 다시 시도하세요"
	}
	switch code {
	case protocol.ErrBanned:
		return code, "채팅이 제한되었습니다"
	case protocol.ErrRateLimited:
		return code, "메시지를 너무 빨리 보내고 있습니다"
	case protocol.ErrSlowMode:
		return code, "슬로우 모드: 잠시 후 다시 보내세요"
	}

	msg := protocol.ChatMessage{ID: newID(), Room: roomName, UserID: c.user.ID, Name: c.user.Name, Text: clean, Ts: time.Now().UnixMilli()}
	data, _ := json.Marshal(msg)
	if err := h.nc.Publish("chat.room."+roomName, data); err != nil {
		return protocol.ErrInternal, "전송에 실패했습니다"
	}
	metricSent.Inc()
	// 기록 저장은 JetStream (실패해도 실시간 전달에는 영향 없음)
	go func() {
		pctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if _, err := h.js.Publish(pctx, "chat.persist", data, jetstream.WithMsgID(msg.ID)); err != nil {
			slog.Warn("chat.persist 발행 실패", "err", err)
		}
	}()
	return "", ""
}

func (h *Hub) onRoomMessage(name string, data []byte) {
	var m protocol.ChatMessage
	if err := json.Unmarshal(data, &m); err != nil {
		return
	}
	h.mu.Lock()
	if r, ok := h.rooms[name]; ok {
		r.pending = append(r.pending, m)
	}
	h.mu.Unlock()
}

func (h *Hub) onControl(name string, data []byte) {
	var s protocol.SystemData
	if err := json.Unmarshal(data, &s); err != nil || s.Code == "" {
		return
	}
	frame := protocol.Encode(protocol.TypeChatSystem, name, "", s)
	h.mu.Lock()
	var members []*Client
	if r, ok := h.rooms[name]; ok {
		for c := range r.members {
			members = append(members, c)
		}
	}
	h.mu.Unlock()
	for _, c := range members {
		c.Enqueue(frame)
	}
}

func newID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
