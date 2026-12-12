# 채팅 프로토콜 v1

전송: WebSocket `/ws` (원시 WebSocket, Socket.IO 아님). 메시지는 모두 JSON 텍스트 프레임입니다.

```jsonc
{ "v": 1, "type": "chat.send", "id": "c-1", "ts": 1765600000000, "room": "ch_42", "data": { "text": "안녕" } }
```

## 흐름

```
클라이언트                         서버
  auth {token?}            →
                           ←       auth.ok {guest, userId, name}
  room.join (room)         →
                           ←       room.joined (room)
  chat.send (room, text)   →       (검증 → NATS chat.room.{room} 발행)
                           ←       chat.batch (room, messages[])   100~300ms 묶음
                           ←       chat.system (room, code)        밴, 슬로우 모드 등
  ping                     →
                           ←       pong
```

## 규칙

| 규칙 | 내용 |
|---|---|
| 인증 | 연결 후 **첫 메시지는 `auth`**. 10초 안에 오지 않으면 연결 종료. 토큰이 없으면 게스트(읽기만 가능) |
| 방 이름 | `ch_{channelId}` |
| 방 수 | 연결당 최대 5개 |
| 메시지 길이 | 1~300자 (앞뒤 공백 제거 후) |
| 도배 방지 | 사용자·방마다 3초에 5개 초과 시 `RATE_LIMITED` |
| 슬로우 모드 | Valkey `slow:chat:{room}` 값(초)마다 1개 |
| 밴 | Valkey `ban:chat:{room}:{userId}`가 있으면 `BANNED` |
| 배칭 | 서버는 방마다 메시지를 모아 **150ms**마다 `chat.batch`로 보냄 (최대 100개) |
| 하트비트 | 클라이언트는 25초마다 `ping`. 서버는 60초 동안 아무것도 못 받으면 연결 종료 |
| 에러 | `error.ref`에 원래 요청의 `id`를 담음. 연결은 유지 (인증 시간 초과만 종료) |
- `room.joined`는 NATS 구독이 서버에 등록된 것을 확인한 뒤 보낸다. 이 응답을 받은 뒤의 메시지는 놓치지 않는다. (NATS가 끊겼거나 2초 안에 확인되지 않으면 경고만 남기고 입장은 허용)
- 한 연결의 메시지는 받은 순서대로 하나씩 처리한다.
