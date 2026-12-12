import 'dotenv/config';
import { hostname } from 'node:os';

/** 환경 변수 설정 (.env 자동 로드) */
export const config = {
  port: Number(process.env.PORT ?? 8083),
  natsUrl: process.env.NATS_URL ?? 'nats://localhost:4222',
  natsUser: process.env.NATS_USER || undefined,
  natsPassword: process.env.NATS_PASSWORD || undefined,
  valkeyHost: process.env.VALKEY_HOST ?? 'localhost',
  valkeyPort: Number(process.env.VALKEY_PORT ?? 6379),
  valkeyPassword: process.env.VALKEY_PASSWORD || undefined,
  jwksUrl: process.env.JWKS_URL ?? 'http://localhost:8080/api/.well-known/jwks.json',
  jwtIssuer: process.env.JWT_ISSUER ?? 'mss-api',
  batchIntervalMs: Number(process.env.BATCH_INTERVAL_MS ?? 150),
  instanceId: process.env.INSTANCE_ID ?? `chat-nest-${hostname()}`,
};
