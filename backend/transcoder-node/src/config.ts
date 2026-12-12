import 'dotenv/config';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const env = (key: string, fallback: string) => process.env[key] || fallback;

/** 환경 변수 설정 (.env 자동 로드). 이름과 기본값은 Go 버전(backend/transcoder-go)과 같다 */
export const config = {
  mode: env('MODE', 'vod'), // vod | live
  natsUrl: env('NATS_URL', 'nats://localhost:4222'),
  natsUser: process.env.NATS_USER || undefined,
  natsPassword: process.env.NATS_PASSWORD || undefined,

  storageBackend: env('STORAGE_BACKEND', 'fs'), // fs | seaweed
  fsRoot: env('STORAGE_FS_ROOT', '../../infra/data/storage'),
  s3: {
    endpoint: env('S3_ENDPOINT', 'http://localhost:8333'),
    bucket: env('S3_BUCKET', 'media'),
    region: env('S3_REGION', 'us-east-1'),
    accessKey: env('S3_ACCESS_KEY', ''),
    secretKey: env('S3_SECRET_KEY', ''),
  },

  workDir: env('WORK_DIR', join(tmpdir(), 'mss-transcoder')), // 임시 작업 폴더
  liveDir: env('LIVE_DIR', '../../infra/data/live'), // 라이브 HLS 출력 (Nginx가 로컬 디스크에서 직접 서빙)
  ingestUrl: env('INGEST_URL', 'rtmp://localhost:1935'),
  hwaccel: env('FFMPEG_HWACCEL', 'none'), // none | nvenc | qsv
  preset: env('FFMPEG_PRESET', 'veryfast'),
  concurrency: Math.max(1, Number.parseInt(env('CONCURRENCY', '1'), 10) || 1),
};
