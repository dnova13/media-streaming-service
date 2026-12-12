# contracts

서비스 사이의 공통 규약입니다. 구현보다 **먼저** 바꾸고, 바꾼 뒤 각 언어의 타입을 함께 갱신합니다.

| 파일 | 내용 | 사용하는 곳 |
|---|---|---|
| `chat-protocol/chat-protocol.schema.json` | 채팅 WebSocket 메시지 (JSON Schema) | web, chat-nest, chat-go, tests/chat-conformance |
| `nats-subjects.md` | NATS subject, 페이로드, JetStream 스트림 | api, api-nest, chat-*, transcoder, transcoder-node |
| `valkey-keys.md` | Valkey 키 이름과 자료구조 | api, chat-* |
| `kafka-topics.md` | 분석 이벤트 토픽 (3단계) | api, web |
| `jwt-claims.md` | JWT 종류와 클레임 | api, chat-*, web |

## 타입 위치

현재는 스키마를 기준으로 손으로 작성한 타입을 씁니다. 스키마를 바꾸면 아래 파일을 함께 고칩니다.

- TypeScript: `frontend/web/src/lib/chat-protocol.ts`, `backend/chat-nest/src/protocol.ts`
- TypeScript (NATS 페이로드): `backend/api-nest/src/chat/chat.ts`, `backend/transcoder-node/src/{vod,live}.ts`
- Go: `backend/chat-go/internal/protocol/protocol.go`
- Kotlin: `backend/api-spring/src/main/kotlin/com/mss/api/chat/ChatContracts.kt`
