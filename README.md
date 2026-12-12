# Media Streaming Service

YouTube 같은 **VOD**와 Twitch 같은 **라이브 스트리밍**을 하나로 제공하는 웹서비스입니다. **개인 서버 1대**에서 셀프호스팅하는 것을 전제로 설계했습니다.

> 현재 단계: **설계 완료, 스토리지 비교 테스트 준비 중** (아직 구현 코드 없음)

## 기술 스택

| 영역 | 기술 |
|---|---|
| 메인 백엔드 | Spring Boot 3 + Kotlin |
| 채팅 | NestJS / Go 이중 구현 (설정으로 교체) |
| 트랜스코딩 | Go + FFmpeg |
| 프론트 | Next.js + TypeScript, hls.js, Uppy |
| 업로드 | tus (tusd) |
| 스토리지 | 파일시스템 / SeaweedFS (설정으로 교체), Nginx 캐시 |
| 데이터 | PostgreSQL, Valkey, Meilisearch |
| 메시징 | NATS (Core + JetStream), Kafka (분석, 3단계) |
| 라이브 | SRS 또는 MediaMTX (RTMP), LL-HLS |
| 인프라 | Docker Compose, Prometheus, Grafana, Loki, restic |

## 구조 요약

```
브라우저 → Nginx ─┬→ Next.js (웹)
                  ├→ Spring API
                  ├→ 채팅 (NestJS 또는 Go, WebSocket)
                  ├→ tusd (업로드) → 파일시스템 또는 SeaweedFS
                  ├→ /vod  (VOD 재생)
                  └→ /live (라이브 재생)
OBS → RTMP 인제스트 → 라이브 트랜스코더 → LL-HLS

서비스 간 통신: NATS / 분석 이벤트: Kafka (3단계)
```

## 설계 원칙

- **교체 가능**: 채팅 서버(NestJS ↔ Go), 스토리지(파일시스템 ↔ SeaweedFS), 검색 엔진을 설정이나 인터페이스로 바꿀 수 있습니다.
- **공통 규약 우선**: 채팅 프로토콜, NATS 주제, Valkey 키를 `contracts/`에 먼저 정의하고 각 언어 타입을 생성합니다.
- **상태 없는 서비스**: 인증은 JWT, 메시지 분배는 NATS, 임시 상태는 Valkey에 둡니다.
- **확실한 이벤트 전달**: 트랜잭셔널 아웃박스로 DB 변경과 이벤트 발행을 일치시킵니다.

## 로드맵

| 단계 | 내용 |
|---|---|
| 0. 테스트 (현재) | 스토리지 A(파일시스템) vs B2(SeaweedFS) 비교, tus 업로드 검증 |
| 1. VOD MVP | 업로드, 트랜스코딩, 재생, 채널, 댓글, 검색 |
| 2. 라이브 | RTMP 인제스트, LL-HLS, 채팅 (NestJS / Go) |
| 3. 고도화 | Kafka 분석 파이프라인, 통계, 추천, 비공개 영상 |

## 문서

| 문서 | 내용 |
|---|---|
| [아키텍처 개요](docs/architecture-overview.md) | 전체 구조, 확정 사항, 핵심 흐름, 저장소 구조, 로드맵, 미정 사항 |
| [백엔드](docs/backend.md) | Spring API 모듈, 업로드(tus), 채팅, 트랜스코딩, NATS, Kafka, Valkey, Meilisearch |
| [DevOps](docs/devops.md) | 컨테이너, 네트워크, Nginx, 운영 설정, 예약 작업, CI/CD, 스토리지 테스트 계획 |
| [프론트엔드](docs/frontend.md) | Next.js 구성, 페이지, 업로드 화면, 채팅 클라이언트, 플레이어 |
| [결정 근거](docs/decisions.md) | 기술 선택 이유, YouTube / Twitch / 치지직 채팅 벤치마킹 |
| [개념 노트](docs/learning-notes.md) | 스트리밍 기본, 인프라, 채팅, MQ/NATS/Kafka, 아웃박스, Flyway, Kotlin, S3, tus, Valkey, Meilisearch |