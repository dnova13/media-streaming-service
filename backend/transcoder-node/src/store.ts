/**
 * 오브젝트 스토리지 추상화 (api의 ObjectStorage와 같은 키 규칙).
 * fs(A안)와 seaweed(B2안, S3 API) 구현을 STORAGE_BACKEND로 고른다.
 */
import { DeleteObjectsCommand, GetObjectCommand, paginateListObjectsV2, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, copyFile, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { config } from './config.js';

export interface Fetched {
  path: string;
  /** 임시 파일을 지운다 */
  cleanup: () => Promise<void>;
}

export interface Store {
  /** key를 로컬 파일로 받아 경로를 돌려준다 */
  fetch(key: string, workDir: string, signal?: AbortSignal): Promise<Fetched>;
  /** 로컬 폴더 전체를 prefix 아래에 올린다 */
  putDir(dir: string, prefix: string, signal?: AbortSignal): Promise<void>;
  putFile(path: string, key: string, signal?: AbortSignal): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
}

export function createStore(cfg: Pick<typeof config, 'storageBackend' | 'fsRoot' | 's3'>): Store {
  switch (cfg.storageBackend) {
    case 'fs':
      return new FsStore(cfg.fsRoot);
    case 'seaweed':
    case 's3':
      return new S3Store(cfg.s3);
    default:
      throw new Error(`알 수 없는 STORAGE_BACKEND: ${cfg.storageBackend}`);
  }
}

const CONTENT_TYPES: Record<string, string> = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.m4s': 'video/iso.segment',
  '.mp4': 'video/mp4',
  '.jpg': 'image/jpeg',
  '.vtt': 'text/vtt',
};

/**
 * dir 안의 파일을 미디어와 재생 목록으로 나눠 돌려준다 (dir 기준 상대 경로).
 * 재생 목록은 미디어를 다 올린 뒤에 올려서, 목록이 보일 때 세그먼트는 이미 있게 한다. master.m3u8은 맨 마지막.
 */
async function listFiles(dir: string): Promise<{ media: string[]; playlists: string[] }> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'));
  const playlists = files.filter((f) => f.endsWith('.m3u8')).sort((a, b) => Number(a === 'master.m3u8') - Number(b === 'master.m3u8'));
  return { media: files.filter((f) => !f.endsWith('.m3u8')), playlists };
}

const joinKey = (prefix: string, name: string) => `${prefix.replace(/\/$/, '')}/${name}`;

/** A안: 로컬 디스크 (Nginx가 같은 폴더를 직접 서빙) */
export class FsStore implements Store {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private resolve(key: string): string {
    const path = resolve(this.root, key);
    if (!path.startsWith(this.root + sep)) throw new Error(`잘못된 키: ${key}`);
    return path;
  }

  /** 파일시스템은 복사 없이 원본 경로를 그대로 쓴다 */
  async fetch(key: string): Promise<Fetched> {
    const path = this.resolve(key);
    await access(path);
    return { path, cleanup: async () => {} };
  }

  async putDir(dir: string, prefix: string, signal?: AbortSignal): Promise<void> {
    const { media, playlists } = await listFiles(dir);
    for (const f of [...media, ...playlists]) {
      signal?.throwIfAborted();
      await this.putFile(join(dir, f), joinKey(prefix, f));
    }
  }

  /** 복사가 끝난 뒤 이름을 바꿔서, 쓰다 만 파일이 보이지 않게 한다 */
  async putFile(path: string, key: string): Promise<void> {
    const dst = this.resolve(key);
    await mkdir(dirname(dst), { recursive: true });
    await copyFile(path, `${dst}.tmp`);
    await rename(`${dst}.tmp`, dst);
  }

  async deletePrefix(prefix: string): Promise<void> {
    await rm(this.resolve(prefix), { recursive: true, force: true });
  }
}

/** B2안: SeaweedFS S3 게이트웨이 (path-style) */
export class S3Store implements Store {
  private readonly s3: S3Client;
  private readonly bucket: string;

  constructor(cfg: (typeof config)['s3']) {
    this.bucket = cfg.bucket;
    this.s3 = new S3Client({
      endpoint: cfg.endpoint,
      region: cfg.region,
      credentials: { accessKeyId: cfg.accessKey, secretAccessKey: cfg.secretKey },
      forcePathStyle: true,
      // AWS 외 S3 호환 저장소와의 호환을 위해 필요할 때만 체크섬 계산
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  async fetch(key: string, workDir: string, signal?: AbortSignal): Promise<Fetched> {
    const path = join(workDir, `src-${randomUUID()}`);
    const cleanup = () => rm(path, { force: true });
    await mkdir(workDir, { recursive: true });
    try {
      const { Body } = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }), { abortSignal: signal });
      await pipeline(Body as Readable, createWriteStream(path), { signal });
    } catch (e) {
      await cleanup();
      throw e;
    }
    return { path, cleanup };
  }

  async putDir(dir: string, prefix: string, signal?: AbortSignal): Promise<void> {
    const { media, playlists } = await listFiles(dir);
    const put = (f: string) => this.putFile(join(dir, f), joinKey(prefix, f), signal);
    // 미디어는 8개씩 동시에, 재생 목록은 순서대로 마지막에 올린다
    const queue = media.values();
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (const f of queue) await put(f);
      }),
    );
    for (const f of playlists) await put(f);
  }

  async putFile(path: string, key: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const upload = new Upload({
      client: this.s3,
      params: { Bucket: this.bucket, Key: key, Body: createReadStream(path), ContentType: CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream' },
      partSize: 16 * 1024 * 1024,
    });
    const abort = () => void upload.abort();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      await upload.done();
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  async deletePrefix(prefix: string): Promise<void> {
    for await (const page of paginateListObjectsV2({ client: this.s3 }, { Bucket: this.bucket, Prefix: prefix })) {
      const keys = (page.Contents ?? []).map((o) => ({ Key: o.Key! }));
      if (keys.length) await this.s3.send(new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: keys, Quiet: true } }));
    }
  }
}
