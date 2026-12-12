// Package limiter 는 contracts/valkey-keys.md 의 채팅 키로 밴, 도배, 슬로우 모드를 검사한다.
package limiter

import (
	"context"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/dnova13/media-streaming-service/backend/chat-go/internal/protocol"
)

const (
	rateWindow = 3 * time.Second
	rateMax    = 5
)

type Limiter struct{ rdb *redis.Client }

func New(rdb *redis.Client) *Limiter { return &Limiter{rdb: rdb} }

// Check 는 보내도 되면 ""를, 아니면 에러 코드를 돌려준다.
func (l *Limiter) Check(ctx context.Context, room, userID string) (string, error) {
	banned, err := l.rdb.Exists(ctx, "ban:chat:"+room+":"+userID).Result()
	if err != nil {
		return "", err
	}
	if banned > 0 {
		return protocol.ErrBanned, nil
	}

	rlKey := "rl:chat:" + userID + ":" + room
	pipe := l.rdb.TxPipeline()
	incr := pipe.Incr(ctx, rlKey)
	pipe.ExpireNX(ctx, rlKey, rateWindow) // 첫 메시지 기준 3초 (보낼 때마다 늘어나지 않게)
	if _, err := pipe.Exec(ctx); err != nil {
		return "", err
	}
	if incr.Val() > rateMax {
		return protocol.ErrRateLimited, nil
	}

	slow, err := l.rdb.Get(ctx, "slow:chat:"+room).Result()
	if err != nil && err != redis.Nil {
		return "", err
	}
	if secs, _ := strconv.Atoi(slow); secs > 0 {
		ok, err := l.rdb.SetNX(ctx, "slowrl:chat:"+room+":"+userID, "1", time.Duration(secs)*time.Second).Result()
		if err != nil {
			return "", err
		}
		if !ok {
			return protocol.ErrSlowMode, nil
		}
	}
	return "", nil
}
