# 프론트엔드

> [아키텍처 개요](architecture-overview.md)로 돌아가기

## 1. 기술 스택

| 항목 | 선택 |
|---|---|
| 프레임워크 | **Next.js (App Router) + TypeScript** |
| 데이터 | TanStack Query + OpenAPI 자동 생성 클라이언트 (Spring 기준) |
| 상태 | Zustand |
| UI | Tailwind CSS, shadcn/ui |
| 플레이어 | **hls.js** (LL-HLS는 `lowLatencyMode`) |
| 업로드 | **Uppy + Tus 플러그인** |
| 채팅 | 자체 WebSocket 클라이언트 + TanStack Virtual |
| 테스트 | Vitest, Playwright |

## 2. 페이지 구성

| 경로 | 화면 | 렌더링 |
|---|---|---|
| `/` | 홈 (추천, 인기, 방송 중) | SSR + 캐시 |
| `/watch/[id]` | VOD 재생, 댓글 | **SSR** (SEO, OG 태그) |
| `/live/[channel]` | 라이브 시청, 채팅 | SSR 셸 + 클라이언트 |
| `/channel/[handle]` | 채널 | SSR |
| `/search` | 검색 (자동완성) | SSR + 클라이언트 |
| `/studio/*` | 업로드(이어 올리기), 영상 관리, 방송 설정, 채팅 관리 | 클라이언트 |
| `/login`, `/signup` | 인증 | |

## 3. 인증

- 토큰은 **httpOnly 쿠키**에 보관합니다. Next.js Route Handler가 중간에서 처리(BFF)하므로 브라우저 JavaScript는 토큰에 직접 접근하지 않습니다.
- 채팅과 업로드는 **수명이 짧은 전용 토큰**을 받아 사용합니다.

## 4. 업로드 화면 (Uppy)

```ts
new Uppy({ restrictions: { maxFileSize: 10 * 1024 ** 3, allowedFileTypes: ['video/*'] } })
  .use(Tus, {
    endpoint: '/upload/',
    chunkSize: 50 * 1024 * 1024,                 // s3store 최소 5MB 조건보다 크게
    retryDelays: [0, 1000, 3000, 5000, 10000],
    removeFingerprintOnSuccess: true,             // 성공하면 브라우저 기록 삭제
    headers: { Authorization: `Bearer ${uploadToken}` },
  });
```

| 기능 | 설명 |
|---|---|
| 자동 재시도 | 네트워크가 끊겨도 같은 화면에서 자동으로 이어 올림 |
| 새로고침 후 재개 | 같은 파일을 다시 고르면 끊긴 지점부터 (파일 지문 → 업로드 주소를 localStorage에 기억) |
| 스튜디오 알림 | "업로드가 중단된 영상이 있습니다" (Spring DB 기록 기반, 다른 기기에서도 표시) |
| 만료 안내 | `UPLOAD_EXPIRED` 상태면 "다시 올려 주세요" |

## 5. 채팅 클라이언트

```
ChatClient (contracts 생성 타입)
 ├─ connect / auth / join / send
 ├─ 재연결: 지수 백오프 + 재입장
 ├─ chat.batch → requestAnimationFrame 단위 렌더링
 └─ 최근 500개만 유지 + 가상 스크롤
```

서버가 chat-nest든 chat-go든 클라이언트 코드는 같습니다.

## 6. 플레이어

| 구분 | 설정 |
|---|---|
| VOD | hls.js, `master.m3u8`에서 화질 자동 전환 (1080/720/480) |
| 라이브 | hls.js `lowLatencyMode: true` (LL-HLS, 지연 2~5초 목표) |
| 미리보기 | 썸네일 스프라이트로 탐색바 미리보기 |

## 7. 분석 이벤트 (3단계)

플레이어에서 재생 시작, 탐색, 버퍼링, 이탈, 시청 시간을 모아 **몇 초마다 묶어서** `/api/events`로 보냅니다. 페이지를 떠날 때는 `navigator.sendBeacon`으로 마지막 묶음을 보냅니다.
