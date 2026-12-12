package hub

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/dnova13/media-streaming-service/backend/chat-go/internal/auth"
	"github.com/dnova13/media-streaming-service/backend/chat-go/internal/protocol"
)

const (
	authTimeout  = 10 * time.Second
	idleTimeout  = 60 * time.Second
	writeTimeout = 5 * time.Second
	sendQueue    = 256

	subscribeTimeout = 2 * time.Second
)

// Client 는 WebSocket 연결 하나다. 쓰기는 전용 고루틴이 순서대로 처리한다.
type Client struct {
	conn   *websocket.Conn
	send   chan []byte
	cancel context.CancelFunc
	user   *auth.User // nil이면 게스트

	mu    sync.Mutex
	rooms map[string]struct{}
}

func (c *Client) InRoom(name string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	_, ok := c.rooms[name]
	return ok
}

// Enqueue 는 보낼 메시지를 큐에 넣는다. 큐가 가득 차면(느린 클라이언트) 연결을 끊는다.
func (c *Client) Enqueue(b []byte) {
	select {
	case c.send <- b:
	default:
		c.cancel()
	}
}

// Serve 는 연결 하나를 끝까지 처리한다.
func (h *Hub) Serve(ctx context.Context, conn *websocket.Conn, verifier *auth.Verifier) {
	ctx, cancel := context.WithCancel(ctx)
	c := &Client{conn: conn, send: make(chan []byte, sendQueue), cancel: cancel, rooms: map[string]struct{}{}}
	metricConnections.Inc()
	defer func() {
		cancel()
		c.mu.Lock()
		rooms := make([]string, 0, len(c.rooms))
		for r := range c.rooms {
			rooms = append(rooms, r)
		}
		c.mu.Unlock()
		for _, r := range rooms {
			h.Leave(c, r)
		}
		metricConnections.Dec()
		_ = conn.CloseNow()
	}()

	go c.writeLoop(ctx)

	// 첫 메시지는 auth (10초 안에)
	if !h.authenticate(ctx, c, verifier) {
		_ = conn.Close(websocket.StatusPolicyViolation, "auth required")
		return
	}
	for {
		readCtx, done := context.WithTimeout(ctx, idleTimeout)
		_, data, err := conn.Read(readCtx)
		done()
		if err != nil {
			return
		}
		h.handle(ctx, c, data)
	}
}

func (h *Hub) authenticate(ctx context.Context, c *Client, verifier *auth.Verifier) bool {
	readCtx, done := context.WithTimeout(ctx, authTimeout)
	defer done()
	_, data, err := c.conn.Read(readCtx)
	if err != nil {
		return false
	}
	var env protocol.Envelope
	if json.Unmarshal(data, &env) != nil || env.Type != protocol.TypeAuth {
		c.Enqueue(protocol.Error(env.ID, protocol.ErrUnauthorized, "첫 메시지는 auth여야 합니다"))
		time.Sleep(100 * time.Millisecond) // 에러 메시지가 나갈 시간
		return false
	}
	var a protocol.AuthData
	_ = json.Unmarshal(env.Data, &a)
	if a.Token == "" {
		c.Enqueue(protocol.Encode(protocol.TypeAuthOK, "", env.ID, protocol.AuthOKData{Guest: true}))
		return true
	}
	u, err := verifier.Verify(ctx, a.Token)
	if err != nil {
		c.Enqueue(protocol.Error(env.ID, protocol.ErrUnauthorized, "채팅 토큰이 유효하지 않습니다"))
		time.Sleep(100 * time.Millisecond)
		return false
	}
	c.user = &u
	c.Enqueue(protocol.Encode(protocol.TypeAuthOK, "", env.ID, protocol.AuthOKData{Guest: false, UserID: u.ID, Name: u.Name}))
	return true
}

func (h *Hub) handle(ctx context.Context, c *Client, data []byte) {
	var env protocol.Envelope
	if err := json.Unmarshal(data, &env); err != nil || env.V != protocol.Version {
		c.Enqueue(protocol.Error("", protocol.ErrBadRequest, "잘못된 메시지 형식입니다"))
		return
	}
	switch env.Type {
	case protocol.TypePing:
		c.Enqueue(protocol.Encode(protocol.TypePong, "", env.ID, nil))
	case protocol.TypeRoomJoin:
		if !protocol.ValidRoom(env.Room) {
			c.Enqueue(protocol.Error(env.ID, protocol.ErrBadRequest, "잘못된 방 이름입니다"))
			return
		}
		c.mu.Lock()
		_, already := c.rooms[env.Room]
		full := len(c.rooms) >= protocol.MaxRoomsPerConn
		c.mu.Unlock()
		if !already && full {
			c.Enqueue(protocol.Error(env.ID, protocol.ErrForbidden, "방은 최대 5개까지 입장할 수 있습니다"))
			return
		}
		if !already {
			if err := h.Join(c, env.Room); err != nil {
				slog.Error("방 입장 실패", "room", env.Room, "err", err)
				c.Enqueue(protocol.Error(env.ID, protocol.ErrInternal, "방 입장에 실패했습니다"))
				return
			}
			c.mu.Lock()
			c.rooms[env.Room] = struct{}{}
			c.mu.Unlock()
			h.WaitSubscribed(env.Room)
		}
		c.Enqueue(protocol.Encode(protocol.TypeRoomJoined, env.Room, env.ID, nil))
	case protocol.TypeRoomLeave:
		c.mu.Lock()
		delete(c.rooms, env.Room)
		c.mu.Unlock()
		h.Leave(c, env.Room)
		c.Enqueue(protocol.Encode(protocol.TypeRoomLeft, env.Room, env.ID, nil))
	case protocol.TypeChatSend:
		var d protocol.SendData
		_ = json.Unmarshal(env.Data, &d)
		if code, msg := h.Send(ctx, c, env.Room, d.Text); code != "" {
			c.Enqueue(protocol.Error(env.ID, code, msg))
		}
	case protocol.TypeAuth:
		c.Enqueue(protocol.Error(env.ID, protocol.ErrBadRequest, "이미 인증되었습니다"))
	default:
		c.Enqueue(protocol.Error(env.ID, protocol.ErrBadRequest, "알 수 없는 메시지 종류입니다"))
	}
}

func (c *Client) writeLoop(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case b := <-c.send:
			wctx, done := context.WithTimeout(ctx, writeTimeout)
			err := c.conn.Write(wctx, websocket.MessageText, b)
			done()
			if err != nil {
				if !errors.Is(err, context.Canceled) {
					slog.Debug("쓰기 실패", "err", err)
				}
				c.cancel()
				return
			}
		}
	}
}
