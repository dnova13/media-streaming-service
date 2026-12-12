# Media Streaming Service

YouTube 같은 **VOD**와 Twitch 같은 **라이브 스트리밍**을 하나로 제공하는 웹서비스입니다. **개인 서버 1대**에서 셀프호스팅하는 것을 전제로 설계했습니다.

> 현재 단계: **VOD와 라이브 구현 완료, 로컬 검증**. 스토리지 본 측정(A vs B2)과 서버 배포 전입니다.

## 기술 스택

| 영역 | 기술 |
|---|---|
| 메인 백엔드 | Spring Boot 3 + Kotlin (기본) / NestJS (설정으로 교체) |
| 채팅 | NestJS / Go 이중 구현 (설정으로 교체) |
| 트랜스코딩 | Go (기본) / Node.js (설정으로 교체) + FFmpeg |
| 프론트 | Next.js + TypeScript, hls.js, Uppy |
| 업로드 | tus (tusd) |
| 스토리지 | 파일시스템 / SeaweedFS (설정으로 교체), Nginx 캐시 |
| 데이터 | PostgreSQL, Valkey, Meilisearch |
| 메시징 | NATS (Core + JetStream), Kafka (분석, 3단계) |
| 라이브 | MediaMTX (RTMP), FFmpeg HLS (1초 세그먼트) |
| 인프라 | Docker Compose, Prometheus, Grafana, Loki, restic |

## 구조 요약

```
브라우저 → Nginx ─┬→ Next.js (웹)
                  ├→ API (Spring 또는 NestJS)
                  ├→ 채팅 (NestJS 또는 Go, WebSocket)
                  ├→ tusd (업로드) → 파일시스템 또는 SeaweedFS
                  ├→ /vod  (VOD 재생)
                  └→ /live (라이브 재생)
OBS → RTMP 인제스트 → 라이브 트랜스코더 → HLS

서비스 간 통신: NATS / 분석 이벤트: Kafka (3단계)
```

## 실행

### 전체를 Docker로

```bash
cd infra && cp .env.example .env
```

`.env`의 비밀 값을 바꾼 뒤 실행합니다.

```bash
docker compose up -d --build
```

- 웹: http://localhost:8088
- OBS: 서버 `rtmp://localhost:1935/live`, 스트림 키는 스튜디오 → 라이브 (키프레임 간격 2초 권장)

| 바꾸려면 | `.env` |
|---|---|
| 메인 API를 NestJS로 | `API_SERVER=nest` (기본 `spring`) |
| 변환 서버를 Node.js로 | `TRANSCODER=node` (기본 `go`) |
| 스토리지 B2안 | `STORAGE_BACKEND=seaweed`, 프로필 `storage-seaweed` |
| 채팅 NestJS / 둘 다 | `CHAT_MODE=nest` / `both`, 프로필 `chat-nest` / `chat-both` |
| Kafka 분석 / 관측 도구 | 프로필 `analytics`(`ANALYTICS_ENABLED=true`) / `ops` |

영상, DB 등 데이터는 프로젝트 폴더의 `data/`에 저장됩니다 (`.env`의 `DATA_DIR`로 변경 가능, git에는 올라가지 않음).

`API_SERVER`와 `TRANSCODER`는 값을 바꾸고 `docker compose up -d --build`를 다시 실행하면 됩니다. DB, 로그인, 영상이 그대로 유지되고 언제든 되돌릴 수 있습니다.

기존 스택을 켜 둔 채 다른 구현을 나란히 띄우려면 `.env`를 `.env.nest`로 복사해 아래 값만 바꾸고 `docker compose --env-file .env.nest up -d --build`를 실행합니다. 브라우저 쿠키는 포트를 구분하지 않으므로, 한쪽은 `localhost`, 다른 쪽은 `127.0.0.1`로 접속해야 로그인이 섞이지 않습니다.

```
COMPOSE_PROJECT_NAME=mss-nest
API_SERVER=nest
TRANSCODER=node
DATA_DIR=../data-nest   # 같은 폴더를 두 스택이 함께 쓰면 DB가 깨진다
HTTP_PORT=8089
RTMP_PORT=1937
PUBLIC_HOST=127.0.0.1
```

스토리지나 채팅을 전환할 때는 이전 프로필의 컨테이너를 먼저 내립니다 (`docker compose down`, 데이터는 유지됨). 두 스토리지 사이에 파일이 자동으로 옮겨지지는 않습니다.

### 로컬 개발

인프라만 컨테이너로 띄우고 앱은 직접 실행합니다. 각 서비스 폴더에서 `.env.example`을 `.env`로 복사해서 씁니다 (`frontend/web`은 `.env.local`).

```bash
cd infra && docker compose -f docker-compose.yml -f docker-compose.dev.yml --profile storage-fs up -d nginx postgres valkey nats meilisearch tusd-fs
```

| 서비스 | 실행 | 포트 |
|---|---|---|
| `backend/api-spring` | `./gradlew bootRun` (설정: `application.properties` + `.env`) | 8080 |
| `backend/api-nest` | `npm install && npm run build && npm start` (`api-spring` 대신) | 8080 |
| `backend/chat-go` | `go run ./cmd/chat-go` | 8082 |
| `backend/chat-nest` | `npm install && npm run build && npm start` | 8083 |
| `backend/transcoder-go` | `go run ./cmd/transcoder` (ffmpeg 필요) | 8090 |
| `backend/transcoder-node` | `npm install && npm run build && npm start` (`transcoder-go` 대신, ffmpeg 필요) | 8090 |
| `frontend/web` | `npm install && npm run dev` | 3000 |

### 테스트

| 대상 | 명령 |
|---|---|
| 두 채팅 서버의 프로토콜 일치 | `cd tests/chat-conformance && npm ci && npm run up && npm test` |
| 두 API, 두 변환 서버의 동작 일치와 전환 (전체 스택) | `tests/api-conformance/run.sh` |
| 두 스토리지 구현의 동작 일치 | `tests/storage-contract/run.sh` |
| 부하 | `tests/load/` (devops 문서 9절) |

## 설계 원칙

- **교체 가능**: 메인 API(Spring ↔ NestJS), 변환 서버(Go ↔ Node.js), 채팅 서버(NestJS ↔ Go), 스토리지(파일시스템 ↔ SeaweedFS), 검색 엔진을 설정이나 인터페이스로 바꿀 수 있습니다.
- **공통 규약 우선**: 채팅 프로토콜, NATS 주제, Valkey 키를 `contracts/`에 먼저 정의하고, 각 구현이 지키는지 공통 테스트로 검사합니다.
- **상태 없는 서비스**: 인증은 JWT, 메시지 분배는 NATS, 임시 상태는 Valkey에 둡니다.
- **확실한 이벤트 전달**: 트랜잭셔널 아웃박스로 DB 변경과 이벤트 발행을 일치시킵니다.

## 로드맵

| 단계 | 내용 |
|---|---|
| 0. 테스트 | 스토리지 A(파일시스템) vs B2(SeaweedFS) 비교. 스크립트는 준비됨, 본 측정 전 |
| 1. VOD MVP (구현됨) | 업로드, 트랜스코딩, 재생, 채널, 댓글, 검색 |
| 2. 라이브 (구현됨) | RTMP 인제스트, HLS, 채팅 (NestJS / Go) |
| 3. 고도화 | Kafka 분석 파이프라인, 통계, 추천, 비공개 영상 |

## 문서

| 문서 | 내용 |
|---|---|
| [아키텍처 개요](docs/architecture-overview.md) | 전체 구조, 확정 사항, 핵심 흐름, 저장소 구조, 로드맵, 미정 사항 |
| [백엔드](docs/backend.md) | Spring API 모듈, 업로드(tus), 채팅, 트랜스코딩, NATS, Kafka, Valkey, Meilisearch |
| [DevOps](docs/devops.md) | 컨테이너, 네트워크, Nginx, 운영 설정, 예약 작업, CI/CD, 스토리지 테스트 계획 |
| [프론트엔드](docs/frontend.md) | Next.js 구성, 페이지, 업로드 화면, 채팅 클라이언트, 플레이어 |
| [결정 근거](docs/decisions.md) | 기술 선택 이유, YouTube / Twitch 채팅 벤치마킹 |
| [개념 노트](docs/learning-notes.md) | 스트리밍 기본, 인프라, 채팅, MQ/NATS/Kafka, 아웃박스, Flyway, Kotlin, S3, tus, Valkey, Meilisearch |
