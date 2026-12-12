# JWT 규약

- 서명: **RS256**. 개인키는 api만 가집니다. 공개키는 `GET /api/.well-known/jwks.json` (JWKS)로 공개합니다.
- 발급자(`iss`): `mss-api`

| 종류 | `aud` | 수명 | 전달 방법 | 추가 클레임 |
|---|---|---|---|---|
| 액세스 토큰 | `mss` | 7일 | httpOnly 쿠키 `mss_at` (또는 `Authorization: Bearer`) | `name`, `handle` |
| 채팅 토큰 | `mss-chat` | 10분 | WebSocket `auth` 메시지 | `name` |
| 업로드 토큰 | `mss-upload` | 6시간 | tus 요청의 `Authorization: Bearer` | `vid` (영상 ID) |

공통 클레임: `sub`(사용자 ID, 문자열), `jti`(UUID), `iat`, `exp`.

로그아웃하면 액세스 토큰의 `jti`를 Valkey `jwt:revoked:{jti}`에 만료 시각까지 저장합니다.
