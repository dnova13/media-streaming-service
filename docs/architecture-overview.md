# 아키텍처 개요

> 비디오(VOD) / 라이브 스트리밍 웹서비스 전체 개요
> 세부 내용: [백엔드](backend.md) · [DevOps](devops.md) · [프론트엔드](frontend.md) · [결정 근거](decisions.md)

## 0. 프로젝트 요약

| 항목 | 내용 |
|---|---|
| 목표 | YouTube 같은 **VOD**와 Twitch 같은 **라이브 스트리밍** 웹서비스를 직접 설계하고 구축 |
| 운영 환경 | **개인 서버 1대** (셀프호스팅) |
| 현재 단계 | 1~2단계 구현 완료(로컬 검증), 스토리지 본 측정(A vs B2)과 서버 배포 전 |

### 확정 사항

| 영역 | 결정 |
|---|---|
| 메인 백엔드 | **Spring Boot 3 + Kotlin** (기본). **NestJS 버전**도 함께 두고 설정으로 교체 |
| 채팅 | **NestJS 버전과 Go 버전 동시 개발**, 설정으로 교체 (둘 다 원시 WebSocket + 공통 프로토콜) |
| 트랜스코딩 | **Go + FFmpeg** (기본). **Node.js 버전**도 함께 두고 설정으로 교체 |
| 프론트 | **Next.js + TypeScript** |
| 스토리지 | **A(Nginx + 파일시스템) / B2(Nginx 캐시 + SeaweedFS)를 설정으로 선택** |
| 업로드 | **tus (tusd + Uppy)**. 이어 올리기, 두 스토리지 모두 지원, 미완료 업로드 자동 정리 |
| 메시징 | **NATS** (Core + JetStream) |
| 캐시 / 카운터 | **Valkey** |
| 검색 | **Meilisearch** |
| 분석 이벤트 | **Kafka** (3단계, KRaft 단일 브로커) |

### 교체 가능 지점

| 영역 | 선택지 | 전환 방법 |
|---|---|---|
| 메인 API | `api-spring` / `api-nest` | `API_SERVER` 환경 변수 |
| 변환 서버 | `transcoder-go` / `transcoder-node` | `TRANSCODER` 환경 변수 |
| 채팅 서버 | `chat-nest` / `chat-go` / 둘 다 | Nginx upstream, Compose 프로필 |
| 스토리지 | `fs` (A) / `seaweed` (B2) | `STORAGE_BACKEND` 환경 변수 |
| 검색 | Meilisearch / (나중에) OpenSearch + nori | `SearchEngine` 인터페이스 |

## 1. 전체 아키텍처

```
                      ┌──────────────────────── 개인 서버 ─────────────────────────┐
브라우저 ─443─→ [nginx] ─┬→ [web]          Next.js                                  │
                      │  ├→ /api    → [api]     Spring Boot + Kotlin                │
                      │  ├→ /ws     → [chat-nest] 또는 [chat-go]   (교체 가능)      │
                      │  ├→ /upload → [tusd] ─→ fs 또는 SeaweedFS   (교체 가능)     │
                      │  │             └ HTTP 훅 → [api]                            │
                      │  ├→ /vod    → fs 직접 또는 SeaweedFS(캐시)  (교체 가능)     │
                      │  └→ /live   → live-hls 볼륨                                 │
OBS ─1935─→ [ingest] → [live-transcoder] → live-hls 볼륨                            │
                      │                                                            │
                      │  [nats]  ← api · chat · transcoder · live-transcoder        │
                      │  [postgres] [valkey] [meilisearch] [seaweedfs]*             │
                      │  [kafka]**  ← api (시청 로그, 분석 이벤트)                   │
                      │  [prometheus] [grafana] [loki] [alloy] [uptime-kuma]        │
                      └────────────────────────────────────────────────────────────┘
                                   * B2 선택 시에만   ** 3단계부터
```

## 2. 데이터 계층 역할

| 구성 요소 | 비유 | 역할 |
|---|---|---|
| **PostgreSQL** | 금고 | 잃으면 안 되는 원본 데이터, 채팅 기록, 통계 결과 |
| **Valkey** | 책상 위 메모장 | 날아가도 복구 가능한 빠른 데이터 (캐시, 카운터, 락) |
| **NATS** | 우체국 | 서비스 사이 실시간 메시지(Core)와 작업 큐(JetStream) |
| **Kafka** | 기록 보관소 | 대량 시청 로그, 분석 이벤트 (3단계) |
| **Meilisearch** | 색인 카드 | PostgreSQL의 검색용 사본 |
| **SeaweedFS / fs** | 창고 | 영상, 이미지 파일 |

## 3. 핵심 흐름

```
[VOD]   업로드 토큰 발급(api) → tus 업로드(tusd) → pre-create 훅 검증
        → post-finish 훅 → api: UPLOADED + outbox(transcode.request)
        → transcoder → transcode.done → api: READY + outbox(search.index)
[라이브] OBS → ingest → MediaMTX HTTP 인증(api) → live.started → live-transcoder → HLS(1초 세그먼트)
        → 종료 시 녹화본 → live-archive/ → live.archived → VOD 흐름으로
[채팅]  채팅 토큰 발급(api) → /ws 접속 → auth → room.join → NATS 분배 → chat.batch
[분석]  (3단계) 플레이어 이벤트 → /api/events → Kafka → 통계 집계 → PostgreSQL
```

## 4. 저장소 구조 (모노레포)

```
/contracts
   chat-protocol/          ← JSON Schema → TS / Go / Kotlin
   nats-subjects.md
   kafka-topics.md
   valkey-keys.md
   jwt-claims.md
/frontend
   web/                    ← Next.js
/backend
   api-spring/             ← Spring Boot + Kotlin (Gradle Kotlin DSL)
   api-nest/               ← NestJS (api-spring과 같은 동작, 같은 DB)
   chat-nest/              ← NestJS
   chat-go/                ← Go
   transcoder-go/          ← Go (vod / live 모드)
   transcoder-node/        ← Node.js (transcoder-go와 같은 동작)
/tests
   chat-conformance/       ← 두 채팅 서버 공통 테스트
   api-conformance/        ← 두 API, 두 변환 서버 공통 테스트와 전환 테스트
   storage-contract/       ← fs / seaweed 공통 테스트
   load/                   ← k6
/infra
   docker-compose.yml (프로필), docker-compose.dev.yml (로컬 개발용)
   nginx/ (templates/, storage/{fs,seaweed}.conf, chat/{go,nest,both}.conf), nats/, mediamtx/, ops/
/docs                      ← 설계 문서
/.github/workflows
```

## 5. 로드맵

| 단계 | 백엔드 | DevOps | 프론트 |
|---|---|---|---|
| **0. 테스트** (스크립트 준비됨) | – | A vs B2 비교, tusd 구성, 이어 올리기와 삭제 검증, k6 측정 | – |
| **1. VOD MVP** (구현됨) | 인증, 채널, 영상, upload 모듈(tus 훅, 만료 정리), transcoder, 댓글, 아웃박스, Valkey 조회수, Meilisearch | Compose(vod), 예약 작업, CI/CD, 백업, storage 계약 테스트 | 홈, 재생, 채널, 검색, 스튜디오 업로드 |
| **2. 라이브** (구현됨) | live 모듈, MediaMTX 인증, live-transcoder, contracts → 호환성 테스트 → chat-nest, chat-go | Compose(live, chat), GPU 설정 | 라이브 시청, 채팅 클라이언트, 방송 설정 |
| **3. 고도화** | Kafka 분석 파이프라인, 통계, 추천, 비공개 영상, 채팅 관리 | Compose(analytics), 관측 대시보드, 채팅 A/B 비교, 외부 CDN 검토 | 분석 이벤트 수집, 통계 화면, 알림 |

## 6. 미정 사항

1. **서버 사양**: CPU, RAM, GPU, 디스크 구성
2. **회선**: 업로드 속도, 고정 IP, 포트 차단 여부
3. **원본 보관 여부**: 지금은 보관이 기본값 (`STORAGE_KEEP_ORIGINAL=true`)
4. **비공개 영상 기능** 여부: 지금은 공개 / 일부 공개(링크가 있는 사람만)만 있음
5. **라이브 지연 목표**: 지금은 1초 세그먼트 일반 HLS. 더 줄여야 하면 LL-HLS(부분 세그먼트) 검토. FFmpeg만으로는 부분 세그먼트를 만들 수 없어 별도 패키저가 필요함
6. **한국어 검색 품질**: Meilisearch 테스트 결과에 따라 OpenSearch 전환 여부
7. **업로드 정리 기준**: 24시간 / 7일 / 3일을 디스크 용량에 맞춰 조정
