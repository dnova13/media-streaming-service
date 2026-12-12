# DevOps

> [아키텍처 개요](architecture-overview.md)로 돌아가기

## 1. 서버와 런타임

| 항목 | 선택 |
|---|---|
| OS | Ubuntu Server 24.04 |
| 컨테이너 | **Docker Compose** (나중에 필요하면 k3s) |
| 디스크 | 데이터는 HDD에 ZFS 미러. DB, JetStream, Kafka, Meilisearch, 변환 임시 공간, 라이브 세그먼트는 NVMe |
| GPU | NVENC 또는 Quick Sync |

## 2. 컨테이너 목록

| 영역 | 컨테이너 |
|---|---|
| 입구 | `nginx` |
| 앱 | `web`, `api`, `chat-nest` / `chat-go`, `transcoder`, `live-transcoder`, `ingest`, `tusd` |
| 데이터 | `postgres`, `valkey`, `nats`, `meilisearch`, `seaweedfs` (B2일 때), `kafka` (3단계) |
| 운영 | `prometheus`, `grafana`, `loki`, `alloy`, `uptime-kuma` |

같은 코드베이스라도 부하 성격이 다르면 컨테이너를 나눕니다 (`api`와 `chat`, `transcoder`와 `live-transcoder`).

### 구현 선택

| `.env` | 값 |
|---|---|
| `API_SERVER` | `spring` (기본) / `nest` |
| `TRANSCODER` | `go` (기본) / `node`. `live-transcoder`도 함께 바뀜 |

값에 따라 `backend/api-{값}`, `backend/transcoder-{값}` 폴더를 빌드합니다. 서비스 이름은 그대로라서 다른 설정은 바꾸지 않습니다. 바꾼 뒤 `docker compose up -d --build`를 실행합니다.

### Compose 프로필

```
storage-fs | storage-seaweed          ← 스토리지 선택
chat-nest  | chat-go | chat-both      ← 채팅 선택
vod, live, analytics, ops             ← 기능 묶음 (analytics = kafka)
```

### 단계별로 띄우는 컨테이너

| 단계 | 컨테이너 |
|---|---|
| 0. 스토리지 테스트 | `nginx`, `tusd`, `seaweedfs` (B2) + 부하 테스트용 `k6` |
| 1. VOD MVP | + `web`, `api`, `transcoder`, `postgres`, `valkey`, `nats`, `meilisearch` |
| 2. 라이브 | + `ingest`, `live-transcoder`, `chat-nest` / `chat-go` |
| 3. 고도화 | + `kafka`, `prometheus`, `grafana`, `loki`, `alloy`, `uptime-kuma` |

## 3. 네트워크, 포트, 볼륨

| 구분 | 내용 |
|---|---|
| 외부 개방 | **443 (nginx), 1935 (ingest)만** |
| 관리 접근 | SSH, Grafana, DB는 **Tailscale 내부에서만** |
| 네트워크 | `edge`: nginx, web, api, chat, tusd, ingest / `internal`(외부 통신 차단): nginx, api, chat, transcoder, DB, NATS, Valkey, Meilisearch, SeaweedFS, Kafka |
| 보존 데이터 | 프로젝트 폴더의 **`data/`** (`DATA_DIR`): `storage` (A), `seaweedfs` (B2), `postgres`, `api-keys`, `nats`, `valkey`, `meilisearch` |
| Docker 볼륨 | 다시 만들 수 있는 것: `live-hls`, `transcode-tmp`, `nginx-cache` / 선택 기능: `kafka-data`, `prometheus-data`, `grafana-data`, `loki-data` |
| 자원 제한 | transcoder 상한, live-transcoder 최소 CPU 보장, Valkey `maxmemory`, Kafka 힙 1GB |

### 저장 폴더 (`data/`)

로컬과 서버 모두 프로젝트 폴더의 `data/`에 저장합니다. 다른 디스크에 두려면 `infra/.env`의 `DATA_DIR`을 절대 경로로 바꿉니다.

- `docker compose down -v`를 해도 `data/`는 남습니다. 대신 **프로젝트 폴더를 지우거나 `git clean -fdx`를 실행하면 함께 사라집니다.**
- 서버에서는 코드를 새로 clone하지 말고 같은 폴더에서 `git pull`로 갱신합니다.
- `data/`는 git에 올라가지 않으므로 백업을 따로 합니다. `postgres`는 실행 중에 폴더를 복사하지 말고 `pg_dump`를 씁니다.
- 로컬 개발 구성(`docker-compose.dev.yml`)은 별도로 `infra/data/`를 씁니다. 두 구성이 같은 DB 폴더를 동시에 열면 DB가 깨집니다.

```yaml
transcoder:
  deploy:
    resources:
      limits: { cpus: "4", memory: 4g }
live-transcoder:
  deploy:
    resources:
      reservations: { cpus: "2" }
```

## 4. Nginx 라우팅

| 경로 | 대상 | 설정 |
|---|---|---|
| `/` | web | |
| `/api/*` | api | `/internal/*`은 외부 차단 |
| `/ws` | `upstream chat` | WebSocket 업그레이드, 긴 타임아웃 |
| `/upload/*` | tusd | `client_max_body_size 0`, `proxy_request_buffering off`, `proxy_http_version 1.1` |
| `/vod/*` | **A**: `alias /data/storage/vod/` / **B2**: filer 프록시 + 캐시 | 세그먼트는 `Cache-Control: immutable`, 플레이리스트는 60초 |
| `/live/*` | live-hls 볼륨 | 플레이리스트는 캐시 금지 |

`infra/nginx/storage/{fs,seaweed}.conf`와 `infra/nginx/chat/{go,nest,both}.conf`를 `STORAGE_BACKEND`, `CHAT_MODE` 값에 따라 템플릿이 불러옵니다. upstream은 `resolve`로 등록해서 컨테이너가 다시 만들어지면 최대 10초 안에 새 주소를 찾습니다.

```nginx
# CHAT_MODE=go → chat/go.conf
upstream chat { zone chat 64k; server chat-go:8080 resolve; }
```

## 5. 서비스별 운영 설정

| 서비스 | 핵심 설정 |
|---|---|
| tusd | `-behind-proxy`, `-base-path=/upload/`, `-max-size=10GB`, `-hooks-http=http://api:8080/internal/tus-hooks`, 스토리지는 `-upload-dir`(A) 또는 `-s3-*`(B2) |
| NATS | `-js`, 서비스별 계정과 subject 단위 권한, 8222 모니터링 |
| Valkey | `maxmemory`, `volatile-lru`, AOF `everysec`, ACL 비밀번호 |
| Meilisearch | 마스터 키, 용도별 API 키, 업그레이드 전 릴리스 노트 확인 |
| Kafka | KRaft 단일 브로커, 힙 1GB, 보관 7일 |
| PostgreSQL | `pg_dump` 매일, Flyway로만 스키마 변경 |
| SeaweedFS | `-volumeSizeLimitMB` 조정, ZFS 미러 위라서 복제는 `000` |

### 라이브 송출 설정 (OBS)

키프레임 간격을 **2초**로 맞춥니다. 첫 키프레임이 올 때까지의 구간은 재생과 녹화에서 빠지고, 간격이 길수록 이 구간이 길어집니다.

### GPU 인코딩

`FFMPEG_HWACCEL`로 nvenc / qsv를 고를 수 있지만, 지금 트랜스코더 이미지(Alpine ffmpeg)로는 검증하지 않았습니다. 서버 GPU가 정해지면 해당 인코더가 든 ffmpeg 이미지와 장치 연결(`devices` / `gpus`)을 추가해야 합니다.

### 공유 볼륨 권한

`api`, `tusd-fs`, `transcoder`는 모두 uid 10001로 실행하고, `init-perms` 컨테이너가 시작할 때 볼륨 소유자를 맞춥니다.

## 6. 예약 작업

| 작업 | 주기 | 담당 |
|---|---|---|
| 아웃박스 릴레이 | 0.5초 | api |
| 조회수 반영 | 1분 | api |
| 미완료 업로드 만료 | 30분 | api → tusd `DELETE` |
| 찌꺼기 업로드 청소 | 주 1회 | api (`ObjectStorage`) |
| 변환 실패 원본 정리 | 하루 1회 | api |
| PostgreSQL 백업 | 하루 1회 | 호스트 cron + restic |

모든 예약 작업은 **Valkey 락**으로 중복 실행을 막습니다.

## 7. CI/CD

```
GitHub Actions (GitHub 호스팅 러너)
 ├─ deploy 푸시, deploy로 가는 PR: Gradle / npm / go test + chat-conformance + api-conformance + storage 계약 테스트 + compose 검증  (구현됨)
 └─ deploy: 이미지 빌드 → GHCR 푸시 → Tailscale SSH → docker compose pull && up -d  (예정)
```

- 개발은 `main`에서 하고, 배포할 때 `main`을 `deploy`에 합칩니다. `main` 푸시만으로는 CI가 돌지 않습니다.
- 개인 서버에 셀프호스팅 러너를 두지 않습니다 (외부 코드가 서버에서 실행될 위험 차단).
- 비밀 값은 서버의 `.env`(권한 600) 또는 Docker secrets로 관리하고, 저장소에는 `.env.example`만 둡니다.

## 8. 관측, 백업, 보안

| 항목 | 내용 |
|---|---|
| 지표 | Prometheus (앱, NATS, Nginx, Valkey, Kafka, 노드, GPU) → Grafana |
| 로그 | Alloy → Loki |
| 상태 감시 | Uptime Kuma |
| 백업 | restic → 외장 디스크와 원격 저장소 (스토리지, PostgreSQL 덤프). Meilisearch, Valkey, Kafka는 재생성 가능하거나 일시 데이터 |
| 보안 | fail2ban, 자동 보안 업데이트, Let's Encrypt (TLS 종료는 아직 compose에 없음, 배포할 때 추가) |

## 9. 스토리지 비교 테스트 (10GB 이내, 본 측정 전)

스크립트는 `tests/load/`에 있습니다: `gen-media.sh`(데이터 생성), `load-media.sh`(스토리지에 복사), `playback.js`(k6), `upload-bench.sh`(tus).

### 비교 대상

| | A안: Nginx + 파일시스템 | B2안: Nginx(캐시) + SeaweedFS |
|---|---|---|
| 저장 | 로컬 디스크 디렉터리 | SeaweedFS (테스트에선 `weed server` 컨테이너 1개) |
| 재생 경로 | Nginx가 파일을 직접 서빙 | Nginx가 캐시하면서 filer(8888)로 프록시 |
| 업로드 경로 | tusd filestore | tusd s3store → SeaweedFS S3(8333) |

### 용량

| 항목 | 구성 | 용량 |
|---|---|---|
| 재생 | 10분 영상 2개, 화질 3단계 × 2안 | 약 2.8GB |
| 업로드 | 1GB 원본 tus 업로드, A와 B2 순서대로 올리고 삭제 | 최대 1GB |
| 파일 수 | 16KB 더미 10만 개 × 2안 | 약 3.2GB |
| Nginx 캐시 | B2만, `max_size=1g` | 최대 1GB |
| SeaweedFS | `-volumeSizeLimitMB=512` | 약 0.5GB |
| **합계** | | **약 8.5GB** |

공간이 빠듯하면 재생 테스트 데이터를 지운 뒤 파일 수 테스트를 합니다 (최대 약 6GB).

### 측정 항목

| 측정 | 항목 |
|---|---|
| 재생 | p50/p95/p99, 처리량, 동시 시청자 50/200/500명 (k6) |
| 캐시 | B2의 캐시 적중 전과 후 |
| 업로드 | tus 1GB 업로드 시간, 중단 후 이어 올리기, tusd `DELETE` 후 파일 정리 확인 |
| 파일 수 | 10만 개 상태의 읽기 지연, 영상 1개 분량 삭제 속도 |
| 자원 / 운영 | CPU, 메모리, I/O, 백업 시간, 재시작 복구 |

### 판단 기준

| 결과 | 결정 |
|---|---|
| A가 단순하고 성능도 비슷함 | A 기본 사용 |
| B2가 파일 수, 백업, 업로드에서 유리함 | B2 기본 사용 |
| 비슷함 | 혼합 (원본은 SeaweedFS, HLS 서빙은 파일시스템) 검토 |

## 10. 개인 서버 제약

| 제약 | 대응 |
|---|---|
| 업로드 대역폭 (기가 회선 기준 1080p 동시 시청 약 150~200명) | 화질 단계 제한, 필요하면 외부 CDN (GB당 과금형) |
| 유동 IP, ISP 포트 차단 | DDNS 또는 VPS 릴레이 (WireGuard/Tailscale) |
| Cloudflare 무료 플랜 | 약관상 영상 트래픽 금지. 웹과 API만 사용 |
| 단일 장애점 | 백업과 복구 절차를 먼저 갖춤 |
