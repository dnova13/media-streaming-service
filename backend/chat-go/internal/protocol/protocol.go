// Package protocol 은 contracts/chat-protocol 의 Go 타입이다.
package protocol

import (
	"encoding/json"
	"regexp"
	"strings"
	"time"
)

const Version = 1

// 클라이언트 → 서버
const (
	TypeAuth      = "auth"
	TypeRoomJoin  = "room.join"
	TypeRoomLeave = "room.leave"
	TypeChatSend  = "chat.send"
	TypePing      = "ping"
)

// 서버 → 클라이언트
const (
	TypeAuthOK     = "auth.ok"
	TypeRoomJoined = "room.joined"
	TypeRoomLeft   = "room.left"
	TypeChatBatch  = "chat.batch"
	TypeChatSystem = "chat.system"
	TypeError      = "error"
	TypePong       = "pong"
)

// 에러 코드
const (
	ErrBadRequest   = "BAD_REQUEST"
	ErrUnauthorized = "UNAUTHORIZED"
	ErrForbidden    = "FORBIDDEN"
	ErrNotJoined    = "NOT_JOINED"
	ErrRateLimited  = "RATE_LIMITED"
	ErrSlowMode     = "SLOW_MODE"
	ErrBanned       = "BANNED"
	ErrInternal     = "INTERNAL"
)

const (
	MaxTextLength   = 300
	MaxRoomsPerConn = 5
	MaxBatchSize    = 100
)

var roomPattern = regexp.MustCompile(`^ch_[A-Za-z0-9_-]{1,64}$`)

// Envelope 는 모든 메시지의 공통 봉투다.
type Envelope struct {
	V    int             `json:"v"`
	Type string          `json:"type"`
	ID   string          `json:"id,omitempty"`
	Ref  string          `json:"ref,omitempty"`
	Ts   int64           `json:"ts,omitempty"`
	Room string          `json:"room,omitempty"`
	Data json.RawMessage `json:"data,omitempty"`
}

type AuthData struct {
	Token string `json:"token,omitempty"`
}

type AuthOKData struct {
	Guest  bool   `json:"guest"`
	UserID string `json:"userId,omitempty"`
	Name   string `json:"name,omitempty"`
}

type SendData struct {
	Text string `json:"text"`
}

// ChatMessage 는 NATS chat.room.* / chat.persist 페이로드이기도 하다.
type ChatMessage struct {
	ID     string `json:"id"`
	Room   string `json:"room"`
	UserID string `json:"userId"`
	Name   string `json:"name"`
	Text   string `json:"text"`
	Ts     int64  `json:"ts"`
}

type BatchData struct {
	Messages []ChatMessage `json:"messages"`
}

// SystemData 는 chat.control.* 페이로드와 같다.
type SystemData struct {
	Code      string `json:"code"`
	UserID    string `json:"userId,omitempty"`
	Seconds   *int   `json:"seconds,omitempty"`
	MessageID string `json:"messageId,omitempty"`
}

type ErrorData struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func ValidRoom(room string) bool { return roomPattern.MatchString(room) }

// NormalizeText 는 앞뒤 공백을 지우고 길이(문자 수)가 맞는지 확인한다.
func NormalizeText(s string) (string, bool) {
	t := strings.TrimSpace(s)
	n := len([]rune(t))
	return t, n >= 1 && n <= MaxTextLength
}

// Encode 는 서버 메시지를 JSON으로 만든다.
func Encode(typ, room, ref string, data any) []byte {
	env := Envelope{V: Version, Type: typ, Room: room, Ref: ref, Ts: time.Now().UnixMilli()}
	if data != nil {
		raw, _ := json.Marshal(data)
		env.Data = raw
	}
	b, _ := json.Marshal(env)
	return b
}

func Error(ref, code, message string) []byte {
	return Encode(TypeError, "", ref, ErrorData{Code: code, Message: message})
}
