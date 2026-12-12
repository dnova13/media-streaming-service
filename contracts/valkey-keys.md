# Valkey 키 규약

형식: `용도:대상:ID`. 날아가도 복구 가능한 데이터만 둡니다.

| 키 | 자료구조 | TTL | 쓰는 곳 | 설명 |
|---|---|---|---|---|
| `cache:video::{id}` | String | 60초 | api | 영상 상세 캐시 (Spring Cache 규칙상 `::`) |
| `views:video:{id}` | String (INCR) | 없음 | api | 조회수 버퍼. 1분마다 PostgreSQL에 반영 후 차감 |
| `rank:videos:{yyyyMMdd}` | Sorted Set | 3일 | api | 일간 인기 순위 (점수 = 조회수) |
| `live:viewers:{channelId}` | Sorted Set | 없음 | api | 시청자 하트비트 (점수 = epoch ms). 60초 지난 항목 제거 후 개수 = 시청자 수 |
| `rl:chat:{userId}:{room}` | String (INCR) | 3초 | chat-* | 도배 방지 (3초에 5개) |
| `slow:chat:{room}` | String (초) | 없음 | api 설정, chat-* 읽기 | 슬로우 모드 간격 |
| `slowrl:chat:{room}:{userId}` | String (SET NX EX) | 슬로우 간격 | chat-* | 슬로우 모드 적용 |
| `ban:chat:{room}:{userId}` | String | 밴 시간 (영구면 없음) | api 설정, chat-* 읽기 | 채팅 밴 |
| `jwt:revoked:{jti}` | String | 토큰 만료까지 | api | 로그아웃한 토큰 |
| `lock:{job}` | String (SET NX PX) | 작업별 | api | 예약 작업 중복 실행 방지 |
