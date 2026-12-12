# 백엔드

> [아키텍처 개요](architecture-overview.md)로 돌아가기

## 1. 서비스 구성

| 서비스 | 기술 | 역할 |
|---|---|---|
| **api-spring** | Spring Boot 3 + Kotlin | 회원, 채널, 영상, 업로드 관리, 라이브, 댓글, 구독, 검색, JWT 발급 |
| **api-nest** | NestJS | `api-spring`과 같은 동작을 하는 TypeScript 구현 (`API_SERVER`로 선택) |
| **chat-nest** | NestJS + `@nestjs/platform-ws` | 채팅 게이트웨이 (TypeScript 구현) |
| **chat-go** | Go + `coder/websocket` | 채팅 게이트웨이 (Go 구현) |
| **transcoder-go** (vod) | Go + FFmpeg | VOD 원본 → HLS 화질별 변환, 썸네일 |
| **transcoder-go** (live) | Go + FFmpeg (GPU) | 라이브 실시간 변환 → HLS(1초 세그먼트) |
| **transcoder-node** | Node.js + FFmpeg | `transcoder-go`의 TypeScript 구현 (vod, live 모두) (`TRANSCODER`로 선택) |
| **tusd** | tus 공식 서버 (Go) | 이어 올리기 업로드. 저장 위치는 filestore 또는 s3store |

## 2. 메인 API (Spring Boot + Kotlin)

| 항목 | 선택 |
|---|---|
| 런타임 | Java 21, **가상 스레드** |
| 구조 | 모듈러 모놀리스 + **Spring Modulith** |
| DB 접근 | Spring Data JPA + **Kotlin JDSL** |
| Kotlin 설정 | `kotlin-spring`, `kotlin-jpa` 플러그인. 엔티티에 `data class` 사용 금지 |
| 마이그레이션 | **Flyway** (SQL 파일로 스키마 버전 관리, 운영에서 `ddl-auto` 금지) |
| 인증 | Spring Security, JWT 발급(RS256/EdDSA), **JWKS** 제공 |
| 메시징 | NATS Java 클라이언트(jnats) + **트랜잭셔널 아웃박스** |
| 분석 이벤트 | Spring Kafka (3단계) |
| 스토리지 | `ObjectStorage` 인터페이스. fs 구현 / seaweed 구현(AWS SDK v2를 S3 표준 클라이언트로 사용) |
| 캐시 | Spring Data Redis + Lettuce → Valkey |
| 검색 | `SearchEngine` 인터페이스 → Meilisearch 구현 |
| API 문서 | springdoc-openapi → 프론트용 TS 클라이언트 자동 생성 |
| 테스트 | JUnit 5, Kotest, Testcontainers |

### 모듈 구성

```
auth       회원가입, 로그인, JWT, 채팅용·업로드용 단기 토큰
channel    채널, 구독
video      영상 메타, 처리 상태, 공개 범위
upload     tus 훅 처리(/internal/tus-hooks), 업로드 상태 기록, 만료 정리
live       스트림 키, 방송 세션, 인제스트 검증(live.auth 응답)
comment    VOD 댓글 (REST + 커서 페이지네이션)
chatadmin  밴, 슬로우 모드, 채팅 삭제 → NATS chat.control.*
search     검색 API, Meilisearch 색인 동기화
stats      조회수 반영(Valkey → PostgreSQL), 인기 순위, (3단계) 분석 이벤트 수집
outbox     아웃박스 저장과 릴레이
```

### NestJS 구현 (`backend/api-nest`)

`API_SERVER=nest`로 Spring 대신 띄웁니다. 컨테이너 이름(`api`)과 포트가 같아서 Nginx, 프론트, tusd, 채팅 서버는 바꿀 것이 없습니다.

| 항목 | 선택 |
|---|---|
| 구조 | Spring 모듈과 같은 이름의 폴더 (`auth`, `channel`, `video`, `upload`, `live` 등) |
| DB 접근 | `pg` + SQL. ORM을 쓰지 않음 |
| 입력 검사 | `zod` |
| 마이그레이션 | `backend/api-spring`의 Flyway SQL을 그대로 읽고, 기록도 `flyway_schema_history`에 같은 체크섬으로 남김. **스키마 변경은 항상 `backend/api-spring` 쪽 SQL 파일로** 합니다 |
| 인증 | `jose`. 같은 키 파일(`api-keys/`)을 써서 서버를 바꿔도 로그인이 유지됨 |
| 메시징 | `nats`. Spring이 만든 durable consumer를 이어 씀 |

Spring에만 있는 것은 API 문서 화면(`/api/docs`)입니다. API를 추가하거나 바꿀 때는 **두 구현을 함께 고치고** `tests/api-conformance`에 검사를 추가합니다.

### Flyway

```
src/main/resources/db/migration/
 ├─ V1__init.sql
 ├─ V2__create_video.sql
 └─ ...
```
- 시작 시 `flyway_schema_history`를 확인하고 미적용 파일만 순서대로 실행합니다.
- 이미 적용된 파일을 수정하면 체크섬 오류가 납니다. 변경은 항상 새 버전 파일로 추가합니다.

### 트랜잭셔널 아웃박스

DB 저장과 NATS 발행은 하나의 트랜잭션으로 묶이지 않습니다(이중 쓰기 문제). 그래서 이벤트를 같은 트랜잭션 안에서 `outbox` 테이블에 먼저 저장하고, 릴레이가 발행합니다.

```
┌──── 하나의 DB 트랜잭션 ────┐
│ ① 업무 데이터 변경          │
│ ② outbox 테이블에 이벤트    │   ← 둘 다 성공하거나 둘 다 실패
└────────────────────────────┘
   → 릴레이(0.5초 주기, Valkey 락) → JetStream 발행(Nats-Msg-Id로 중복 제거) → 발행 완료 표시
```

- 릴레이가 발행 직후 죽으면 같은 이벤트가 다시 발행될 수 있습니다. JetStream 중복 제거와 함께 **받는 쪽도 멱등하게** 만듭니다.
- 사용처: `transcode.request`, `live.started`/`live.ended`, `chat.control.*`, `search.index`

### 스토리지 클라이언트

S3 API는 오브젝트 스토리지의 사실상 표준입니다. AWS SDK v2는 AWS가 아니라 **SeaweedFS S3 게이트웨이를 가리키는 S3 클라이언트**로 씁니다.

```kotlin
S3Client.builder()
    .endpointOverride(URI.create("http://seaweedfs:8333"))
    .region(Region.US_EAST_1)          // 형식상 필요한 값
    .forcePathStyle(true)
    .credentialsProvider(...)
    .build()
```

```kotlin
interface ObjectStorage {
    fun put(key: String, input: InputStream, contentType: String, size: Long)
    fun get(key: String, range: LongRange? = null): InputStream
    fun exists(key: String): Boolean
    fun delete(key: String)
    fun deletePrefix(prefix: String)
    fun cleanupOrphanUploads(olderThan: Duration)
}
```

## 3. 업로드 (tus)

### 동작 원리

| 단계 | 요청 | 의미 |
|---|---|---|
| 생성 | `POST /upload/` + `Upload-Length` | 업로드 주소(`/upload/abc123`) 발급 |
| 전송 | `PATCH` + `Upload-Offset` | 16MB 조각 단위로 이어서 씀 |
| 끊김 후 | `HEAD` → `Upload-Offset` 응답 | 서버가 어디까지 받았는지 확인 |
| 재개 | 그 지점부터 `PATCH` | 이어 올리기 |
| 삭제 | `DELETE` | 업로드 취소, 만료 정리 |

### 이어 올리기 기록

| 위치 | 기록 내용 |
|---|---|
| tusd (A안, filestore) | 데이터 파일 `abc123` + 정보 파일 `abc123.info`. **Offset은 데이터 파일 크기** |
| tusd (B2안, s3store) | S3 멀티파트 업로드 + `abc123.info` + 5MB 미만 자투리 `abc123.part`. **Offset은 파트 크기 합 + 자투리** |
| 브라우저 | localStorage에 **파일 지문 → 업로드 주소** |
| Spring DB | `tus_upload_id`, `uploaded_bytes`, `last_activity_at` |

### tusd 훅 → Spring (HTTP)

| 훅 | Spring이 하는 일 |
|---|---|
| `pre-create` | 업로드 토큰, 크기, 형식, 용량 한도 검증. 업로드 ID를 `{videoId}.{시도ID}`로 지정 (늦게 온 이전 시도의 훅이 새 업로드를 덮어쓰지 않게) |
| `post-create` | `tus_upload_id` 기록 |
| `pre-terminate` | 내부 토큰(만료 정리) 또는 본인 업로드 토큰일 때만 삭제 허용 |
| `post-receive` | `uploaded_bytes`, `last_activity_at` 갱신 (일정 간격마다만) |
| `post-finish` | 상태를 `UPLOADED`로 변경 + outbox(`transcode.request`) (한 트랜잭션) |
| `post-terminate` | 업로드 취소 처리 |

### 업로드 흐름

```
① POST /api/videos → { videoId, uploadToken }       (상태: UPLOAD_PENDING)
② Uppy → POST /upload/ → pre-create 훅 검증          (상태: UPLOADING)
③ PATCH 반복 (끊기면 HEAD → 이어서 PATCH)
④ post-finish 훅 → UPLOADED + outbox(transcode.request)
⑤ transcoder가 raw/{videoId}.{시도ID} 변환 → transcode.done → READY
```

### 파일 수명 정책

| 대상 | 정리 시점 | 방법 |
|---|---|---|
| 미완료 업로드 | 활동 없이 **24시간** 또는 생성 후 **7일** | Spring 예약 작업(30분마다, Valkey 락) → tusd `DELETE` → 상태 `UPLOAD_EXPIRED` |
| DB에 없는 찌꺼기 | **7일** 경과 | 주 1회 `ObjectStorage.cleanupOrphanUploads`. A안은 오래된 `.info` 정리, B2안은 진행 중 멀티파트 중단 |
| 변환 실패 원본 | 재시도용으로 **3일** 보관 후 삭제 | Spring 예약 작업 |
| 변환 완료 원본 | 원본 보관 여부에 따름 (미정) | 보관 또는 변환 직후 삭제 |
| 브라우저 기록 | 성공 시 즉시 삭제, 만료된 건 404로 자연 정리 | Uppy `removeFingerprintOnSuccess` |

tusd `DELETE`가 스토리지별 삭제를 처리하므로 만료 정리는 A와 B2 모두 같은 코드로 동작합니다.

## 4. 채팅 서버 (이중 구현)

두 서버 모두 **상태를 갖지 않아야** 교체할 수 있습니다.

| 상태 | 위치 |
|---|---|
| 인증 | Spring JWT를 공개키(JWKS)로 검증만 함 |
| 방 메시지 분배 | NATS `chat.room.{id}` (Core) |
| 밴, 슬로우 모드 | NATS `chat.control.{id}` (Core, Spring이 발행) |
| 도배 방지 | Valkey `rl:chat:{userId}:{roomId}` |
| 채팅 기록 | JetStream `chat.persist` → 저장 담당 → PostgreSQL |

### 공통 프로토콜

`contracts/chat-protocol`에 JSON Schema로 정의하고, 각 언어 타입은 이에 맞춰 직접 작성합니다 (일치 여부는 공통 테스트로 검사).

```jsonc
{ "v": 1, "type": "chat.send", "id": "uuid", "ts": 1765600000000, "room": "ch_123", "data": {} }
```

| 방향 | type |
|---|---|
| 클라이언트 → 서버 | `auth`, `room.join`, `room.leave`, `chat.send`, `ping` |
| 서버 → 클라이언트 | `auth.ok`, `error`, `chat.batch` (100~300ms 배칭), `chat.system`, `pong` |

- `tests/chat-conformance`를 두 서버에 똑같이 돌려서 둘 다 통과해야 합니다.
- NATS가 분배하므로 두 서버를 동시에 띄워도 같은 방에서 대화할 수 있습니다. 실사용 비교와 무중단 전환이 가능합니다.

## 5. 트랜스코딩 (Go / Node.js)

기본은 Go(`backend/transcoder-go`)이고, `TRANSCODER=node`로 같은 동작의 Node.js 버전을 씁니다. 실제 변환은 둘 다 FFmpeg가 하므로 속도와 화질은 같습니다. Node.js 버전은 웹 프레임워크 없이 NATS에서 작업을 꺼내 처리합니다.

| 항목 | 내용 |
|---|---|
| VOD | JetStream `transcode.request` → FFmpeg → 1080/720/480 HLS(fMP4) + 썸네일 → `Store` 인터페이스 |
| 라이브 | ingest 수신 → FFmpeg(`FFMPEG_HWACCEL=none/nvenc/qsv`) → 720/480 HLS, 1초 세그먼트 → `live-hls` 볼륨 (항상 로컬). 원본은 재인코딩 없이 녹화 → `live-archive/` |
| 제어 | Go는 `context`와 세마포어, Node.js는 `AbortSignal`과 워커 루프 수로 취소와 동시 실행 수 제한 |
| 우선순위 | 라이브가 항상 먼저. VOD 워커는 자원 상한 |
| 실패 처리 | 최대 3번 시도 후 `FAILED`. 긴 작업은 InProgress로 재전달 방지 |
| 중복 대비 | 다시 변환해도 결과를 통째로 교체하고, api는 이미 `READY`면 무시 |

```go
type Store interface {
    Fetch(ctx context.Context, key, workDir string) (path string, cleanup func(), err error)
    PutDir(ctx context.Context, dir, prefix string) error
    PutFile(ctx context.Context, path, key string) error
    DeletePrefix(ctx context.Context, prefix string) error
}
```

## 6. 스토리지 (A / B2 교체)

| 원칙 | 내용 |
|---|---|
| 키 = 경로 | `vod/{videoId}/720p/seg_00001.m4s`. A에서는 디렉터리, B2에서는 오브젝트 키 |
| 공통 기능만 | 저장, 읽기, 범위 읽기, 존재 확인, 삭제, 경로 단위 일괄 삭제, 찌꺼기 정리 |
| 인터페이스 | Spring `ObjectStorage`, Go `Store` |
| 클라이언트 URL 동일 | 항상 `/vod/...`, `/upload/...` |
| 데이터 이전 | `rclone sync`로 양방향 복사 |

```
raw/{videoId}.{시도ID}             ← 업로드 원본 (tusd가 저장, 옆에 .info)
vod/{videoId}/master.m3u8
vod/{videoId}/{1080p|720p|480p}/index.m3u8, seg_*.m4s
vod/{videoId}/thumbs/poster.jpg
live-archive/{sessionId}.mp4
```

## 7. NATS

### 주제 규약

| Subject | 층 | 패턴 | 발행 → 구독 |
|---|---|---|---|
| `chat.room.{id}` | Core | Pub/Sub | chat → 모든 chat |
| `chat.control.{id}` | Core | Pub/Sub | api → 모든 chat |
| `chat.persist` | JetStream | Queue | chat → 저장 담당 |
| `transcode.request` / `transcode.done` | JetStream | Queue | api ↔ transcoder |
| `transcode.progress` | Core | Pub/Sub | transcoder → api |
| `live.started` / `live.ended` | JetStream | Pub/Sub | api → live-transcoder |
| `live.archived` | JetStream | Queue | live-transcoder → api (녹화본을 VOD로 등록) |
| `search.index` | JetStream | Queue | api → 색인 담당 |

### JetStream 보관함

| Stream | 주제 | 보관 정책 |
|---|---|---|
| `TRANSCODE` | `transcode.request`, `transcode.done` | 처리 완료 시 삭제 |
| `CHAT_PERSIST` | `chat.persist` | 처리 완료 시 삭제, 최대 1GB |
| `EVENTS` | `live.>`, `search.index` | 7일 보관 |

## 8. Kafka (3단계)

| 토픽 | 내용 | 소비자 |
|---|---|---|
| `playback.events` | 재생 시작, 탐색, 버퍼링, 이탈, 시청 시간 | 통계 집계, 추천 데이터 준비 |
| `engagement.events` | 좋아요, 구독, 공유, 검색어 | 통계 집계, 인기 순위 |

브라우저 → `/api/events`(Spring, 묶음 전송) → Kafka. 브라우저가 Kafka에 직접 붙지 않습니다.

## 9. Valkey 키 규약

| 용도 | 키 | 자료구조 |
|---|---|---|
| 조회수 | `views:video:{id}` | `INCR` → 1분마다 PostgreSQL 반영 |
| 라이브 시청자 수 | `live:viewers:{channelId}` | Sorted Set (하트비트) |
| 도배 방지 | `rl:chat:{userId}:{roomId}` | `INCR` + `EXPIRE` |
| 인기 순위 | `rank:videos:{yyyyMMdd}` | Sorted Set |
| 로그아웃 토큰 | `jwt:revoked:{jti}` | String (TTL) |
| 분산 락 | `lock:{작업명}` | `SET NX PX` |

도배 방지의 `EXPIRE`는 `NX`로 걸어서 첫 메시지 기준 3초 창이 되게 합니다.

원칙: Valkey에는 **날아가도 복구할 수 있는 데이터만** 둡니다.

## 10. Meilisearch 인덱스

| 인덱스 | 검색 대상 | 필터 / 정렬 |
|---|---|---|
| `videos` | 제목, 태그, 채널명, 설명 | 채널, 길이 / 조회수, 게시일 |
| `channels` | 채널명, 핸들, 소개 | – / 구독자 수 |

```json
{
  "searchableAttributes": ["title", "tags", "channelName", "description"],
  "filterableAttributes": ["channelId", "durationSec"],
  "sortableAttributes": ["viewCount", "publishedAt"],
  "rankingRules": ["words", "typo", "proximity", "attribute", "exactness", "viewCount:desc"]
}
```

- 원본은 PostgreSQL. outbox → `search.index` → 색인 담당 → Meilisearch.
- 검색은 Spring API를 거쳐서 권한을 강제합니다. **공개 영상만 색인**하므로 일부 공개나 처리 중인 영상은 검색에 나오지 않습니다.
- 한국어 검색 품질을 초기에 테스트합니다. 부족하면 OpenSearch + nori로 교체합니다.
