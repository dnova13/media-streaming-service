# 프론트엔드

> [아키텍처 개요](architecture-overview.md)로 돌아가기

## 1. 기술 스택

| 항목 | 선택 |
|---|---|
| 프레임워크 | **Next.js (App Router) + TypeScript** |
| 데이터 | 서버 컴포넌트 `fetch`(쿠키 전달) + 얇은 클라이언트 `api()` 함수 |
| UI | 전역 CSS (나중에 화면이 늘면 TanStack Query, Tailwind, shadcn/ui 도입) |
| 플레이어 | **hls.js** |
| 업로드 | **Uppy + Tus 플러그인** |
| 채팅 | 자체 WebSocket 클라이언트 |
| 테스트 | 타입 검사와 빌드 (Vitest, Playwright는 예정) |

## 2. 페이지 구성

| 경로 | 화면 | 렌더링 |
|---|---|---|
| `/` | 홈 (방송 중, 오늘의 인기, 최신) | SSR |
| `/watch/[id]` | VOD 재생, 댓글 | **SSR** (SEO, OG 태그) |
| `/channel/[handle]/live` | 라이브 시청, 채팅 (`/live/*`는 HLS 파일 경로라 사용 불가) | SSR 셸 + 클라이언트 |
| `/channel/[handle]` | 채널 | SSR |
| `/search` | 검색 (영상, 채널) | SSR |
| `/studio/*` | 업로드(이어 올리기), 영상 관리, 방송 설정, 채팅 관리 | 클라이언트 |
| `/login`, `/signup` | 인증 | |

## 3. 인증

- 토큰은 **httpOnly 쿠키**에 보관합니다. 쿠키는 Spring API가 직접 내려 주고 같은 도메인이라 자동으로 전송됩니다. 별도 BFF는 두지 않습니다. 서버 컴포넌트는 받은 쿠키를 API 요청에 그대로 전달합니다.
- 채팅과 업로드는 **수명이 짧은 전용 토큰**을 받아 사용합니다.

## 4. 업로드 화면 (Uppy)

```ts
new Uppy({ restrictions: { maxNumberOfFiles: 1, allowedFileTypes: ['video/*'] } })
  .use(Tus, {
    endpoint: '/upload/',
    chunkSize: 16 * 1024 * 1024,                 // s3store 최소 5MB 조건보다 크게
    retryDelays: [0, 1000, 3000, 5000, 10000],
    removeFingerprintOnSuccess: true,             // 성공하면 브라우저 기록 삭제
    headers: { Authorization: `Bearer ${uploadToken}` },
  });
```

| 기능 | 설명 |
|---|---|
| 자동 재시도 | 네트워크가 끊겨도 같은 화면에서 자동으로 이어 올림 |
| 새로고침 후 재개 | 같은 파일을 다시 고르면 끊긴 지점부터 (파일 지문 → 업로드 주소를 localStorage에 기억) |
| 스튜디오 이어 올리기 | 중단된 영상과 진행량을 내 영상 목록에 표시 (Spring DB 기록 기반) |
| 만료 안내 | `UPLOAD_EXPIRED`는 목록에 "업로드 만료"로 표시 |

## 5. 채팅 클라이언트

```
ChatClient (contracts/chat-protocol v1)
 ├─ connect / auth / join / send
 ├─ 재연결: 지수 백오프 + 재입장
 ├─ chat.batch 단위 렌더링
 └─ 최근 300개만 유지
```

서버가 chat-nest든 chat-go든 클라이언트 코드는 같습니다.

## 6. 플레이어

| 구분 | 설정 |
|---|---|
| VOD | hls.js, `master.m3u8`에서 화질 자동 전환 (1080/720/480) |
| 라이브 | hls.js, 1초 세그먼트 HLS에서 최신 지점의 세그먼트 3개 뒤를 재생 (실제 지연은 OBS 키프레임 간격에 좌우) |
| 미리보기 | 포스터 이미지만 구현. 탐색바 미리보기는 예정 |

## 7. 분석 이벤트 (3단계, 화면 쪽 수집은 미구현)

플레이어에서 재생 시작, 탐색, 버퍼링, 이탈, 시청 시간을 모아 **몇 초마다 묶어서** `/api/events`로 보냅니다. 페이지를 떠날 때는 `navigator.sendBeacon`으로 마지막 묶음을 보냅니다.
