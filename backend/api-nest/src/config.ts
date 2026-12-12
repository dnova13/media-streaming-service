import 'dotenv/config';

const env = (key: string, fallback: string) => process.env[key] || fallback;
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 환경 변수 설정 (.env 자동 로드). 이름과 기본값은 Spring 버전의 application.properties와 같다. 시간 단위는 초 */
export const config = {
  port: Number(env('SERVER_PORT', '8080')),
  db: {
    url: env('DB_URL', 'postgresql://localhost:5432/mss').replace(/^jdbc:/, ''),
    user: env('DB_USERNAME', 'mss'),
    password: env('DB_PASSWORD', 'mss'),
    migrationsDir: env('MIGRATIONS_DIR', '../api-spring/src/main/resources/db/migration'),
  },
  valkey: {
    host: env('VALKEY_HOST', 'localhost'),
    port: Number(env('VALKEY_PORT', '6379')),
    password: process.env.VALKEY_PASSWORD || undefined,
  },
  nats: {
    url: env('NATS_URL', 'nats://localhost:4222'),
    user: process.env.NATS_USER || undefined,
    password: process.env.NATS_PASSWORD || undefined,
  },
  jwt: {
    issuer: 'mss-api',
    privateKeyPath: env('JWT_PRIVATE_KEY_PATH', './keys/jwt-private.pem'),
    accessTtl: 7 * DAY,
    chatTtl: 10 * MINUTE,
    uploadTtl: 6 * HOUR,
  },
  cookie: { name: 'mss_at', secure: env('COOKIE_SECURE', 'false') === 'true' },
  storage: {
    backend: env('STORAGE_BACKEND', 'fs'), // fs | seaweed
    fsRoot: env('STORAGE_FS_ROOT', '/data/storage'),
    keepOriginal: env('STORAGE_KEEP_ORIGINAL', 'true') === 'true',
    s3: {
      endpoint: env('S3_ENDPOINT', 'http://seaweedfs:8333'),
      bucket: env('S3_BUCKET', 'media'),
      region: env('S3_REGION', 'us-east-1'),
      accessKey: env('S3_ACCESS_KEY', ''),
      secretKey: env('S3_SECRET_KEY', ''),
    },
  },
  upload: {
    maxSizeBytes: 10 * 1024 ** 3,
    idleExpire: DAY,
    maxAge: 7 * DAY,
    failedRetention: 3 * DAY,
    tusdInternalUrl: env('TUSD_INTERNAL_URL', 'http://tusd:8080/upload/'),
  },
  internalToken: env('INTERNAL_TOKEN', 'change-me-internal-token'),
  search: { url: env('MEILI_URL', 'http://meilisearch:7700'), apiKey: process.env.MEILI_API_KEY || undefined },
  live: { ingestUrl: env('LIVE_INGEST_URL', 'rtmp://localhost:1935/live') },
  analytics: { enabled: env('ANALYTICS_ENABLED', 'false') === 'true', kafka: env('KAFKA_BOOTSTRAP', 'localhost:9092') },
};
