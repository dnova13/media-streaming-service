# Kafka 토픽 (3단계, analytics 프로필)

브라우저 → `POST /api/events` (묶음) → api → Kafka. 브라우저가 Kafka에 직접 붙지 않습니다.
키는 `videoId` (같은 영상의 이벤트 순서 보장).

| 토픽 | 이벤트 | 페이로드 |
|---|---|---|
| `playback.events` | `play`, `pause`, `seek`, `buffer`, `heartbeat`, `ended`, `leave` | `{ type, videoId, sessionId, viewerId, positionSec, ts, extra? }` |
| `engagement.events` | `subscribe`, `comment`, `share`, `search` | `{ type, targetId, viewerId, ts, extra? }` |

보관 7일, 파티션 3개, 복제 1 (단일 브로커).
