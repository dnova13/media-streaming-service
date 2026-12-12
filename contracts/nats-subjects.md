# NATS 규약

모든 페이로드는 JSON(UTF-8)입니다. `eventId`는 아웃박스 이벤트 ID(UUID)이고, JetStream 발행 시 `Nats-Msg-Id` 헤더에도 같은 값을 넣습니다.

## Subject

| Subject | 층 | 패턴 | 발행 → 구독 | 페이로드 |
|---|---|---|---|---|
| `chat.room.{room}` | Core | Pub/Sub | chat-* → 모든 chat-* | `ChatMessage` (chat-protocol 참고) |
| `chat.control.{room}` | Core | Pub/Sub | api → 모든 chat-* | `{ code, userId?, seconds?, messageId? }` (= SystemData) |
| `chat.persist` | JetStream | Queue | chat-* → api | `ChatMessage` |
| `transcode.request` | JetStream | Queue | api → transcoder(vod) | `{ eventId, videoId, sourceKey }` |
| `transcode.progress` | Core | Pub/Sub | transcoder → api | `{ videoId, percent }` |
| `transcode.done` | JetStream | Queue | transcoder → api | `{ videoId, status: "READY"\|"FAILED", durationSec?, renditions?, error? }` |
| `live.started` | JetStream | Pub/Sub | api → transcoder(live) | `{ eventId, channelId, sessionId, streamPath }` |
| `live.ended` | JetStream | Pub/Sub | api → transcoder(live) | `{ eventId, channelId, sessionId }` |
| `live.archived` | JetStream | Queue | transcoder(live) → api | `{ channelId, sessionId, sourceKey }` |
| `search.index` | JetStream | Queue | api → api(색인 담당) | `{ eventId, entity: "video"\|"channel", id, op: "upsert"\|"delete" }` |

## JetStream 스트림

스트림은 **api가 시작할 때 만듭니다** (없으면 생성, 있으면 설정 갱신). 다른 서비스는 스트림이 생길 때까지 재시도합니다.

| Stream | Subjects | Retention | 보관 |
|---|---|---|---|
| `TRANSCODE` | `transcode.request`, `transcode.done` | WorkQueue | 처리 완료 시 삭제, 중복 제거 창 2분 |
| `CHAT_PERSIST` | `chat.persist` | WorkQueue | 최대 1GB |
| `EVENTS` | `live.>`, `search.index` | Limits | 7일 |

## Durable consumer

| Consumer | Stream | Filter | 소유 |
|---|---|---|---|
| `transcoder-vod` | TRANSCODE | `transcode.request` | transcoder (vod 모드) |
| `api-transcode-done` | TRANSCODE | `transcode.done` | api |
| `api-chat-persist` | CHAT_PERSIST | `chat.persist` | api |
| `api-search-index` | EVENTS | `search.index` | api |
| `api-live-archived` | EVENTS | `live.archived` | api |
| `transcoder-live` | EVENTS | `live.started`, `live.ended` | transcoder (live 모드) |
