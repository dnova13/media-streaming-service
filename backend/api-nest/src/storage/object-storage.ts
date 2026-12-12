import {
  AbortMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  paginateListObjectsV2,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  type ListMultipartUploadsCommandOutput,
} from '@aws-sdk/client-s3';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { config } from '../config';

export const RAW_PREFIX = 'raw/';

/** tusd 파일 이름에서 영상 ID 추출: {id}.{시도ID}, {id}.{시도ID}.info, {id}.{시도ID}+{multipartId} */
export const videoIdOf = (name: string): string => name.split(/[+.]/, 1)[0]!;

export type IsKnown = (videoId: string) => Promise<boolean>;

/**
 * 스토리지 추상화. 키 = 경로 (예: vod/{videoId}/720p/seg_00001.m4s).
 * fs(A안)와 seaweed(B2안) 구현이 같은 동작을 해야 한다 (tests/storage-contract).
 */
export abstract class ObjectStorage {
  abstract put(key: string, body: Buffer, contentType: string): Promise<void>;
  abstract get(key: string): Promise<Buffer>;
  abstract exists(key: string): Promise<boolean>;
  abstract delete(key: string): Promise<void>;
  /** 이름이 prefix로 시작하는 모든 키 삭제 (S3 prefix 의미) */
  abstract deletePrefix(prefix: string): Promise<void>;
  /** tusd가 남긴 raw/ 아래 찌꺼기 정리. olderThan 이전이고 isKnown이 false인 업로드만 지우고 개수를 돌려준다 */
  abstract cleanupOrphanUploads(olderThan: Date, isKnown: IsKnown): Promise<number>;
}

export function createObjectStorage(): ObjectStorage {
  switch (config.storage.backend) {
    case 'fs':
      return new FsObjectStorage(config.storage.fsRoot);
    case 'seaweed':
      return new S3ObjectStorage(config.storage.s3);
    default:
      throw new Error(`알 수 없는 STORAGE_BACKEND: ${config.storage.backend} (fs | seaweed)`);
  }
}

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

/** A안: 로컬 파일시스템 (Nginx가 같은 폴더를 직접 서빙) */
export class FsObjectStorage extends ObjectStorage {
  private readonly root: string;

  constructor(root: string) {
    super();
    this.root = resolve(root);
  }

  private resolve(key: string): string {
    const path = resolve(this.root, key);
    if (!path.startsWith(this.root + sep)) throw new Error(`잘못된 키: ${key}`);
    return path;
  }

  async put(key: string, body: Buffer): Promise<void> {
    const path = this.resolve(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.resolve(key));
  }

  async exists(key: string): Promise<boolean> {
    return stat(this.resolve(key)).then((s) => s.isFile(), () => false);
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }

  async deletePrefix(prefix: string): Promise<void> {
    const cut = prefix.lastIndexOf('/');
    const dir = this.resolve(prefix.slice(0, cut));
    const name = prefix.slice(cut + 1);
    if (!name) return rm(dir, { recursive: true, force: true }); // "vod/{id}/" 는 폴더째 지운다
    for (const entry of await this.list(dir)) {
      if (entry.startsWith(name)) await rm(resolve(dir, entry), { recursive: true, force: true });
    }
  }

  async cleanupOrphanUploads(olderThan: Date, isKnown: IsKnown): Promise<number> {
    const dir = this.resolve(RAW_PREFIX);
    let count = 0;
    for (const entry of await this.list(dir)) {
      const path = resolve(dir, entry);
      const info = await stat(path).catch(() => null);
      if (!info?.isFile() || info.mtime >= olderThan || (await isKnown(videoIdOf(entry)))) continue;
      await rm(path, { force: true });
      count++;
    }
    return count;
  }

  private async list(dir: string): Promise<string[]> {
    return readdir(dir).catch((e) => {
      if (isMissing(e)) return [];
      throw e;
    });
  }
}

/** B2안: SeaweedFS S3 게이트웨이 (AWS SDK를 S3 표준 클라이언트로 사용) */
export class S3ObjectStorage extends ObjectStorage {
  private readonly s3: S3Client;
  private readonly bucket: string;

  constructor(cfg: typeof config.storage.s3) {
    super();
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

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }

  async get(key: string): Promise<Buffer> {
    const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await res.Body!.transformToByteArray());
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch (e) {
      if (e instanceof S3ServiceException && e.$metadata.httpStatusCode === 404) return false;
      throw e;
    }
  }

  async delete(key: string): Promise<void> {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async deletePrefix(prefix: string): Promise<void> {
    await this.deleteKeys((await this.list(prefix)).map((o) => o.key));
  }

  async cleanupOrphanUploads(olderThan: Date, isKnown: IsKnown): Promise<number> {
    const orphan = async (key: string, at: Date) => at < olderThan && !(await isKnown(videoIdOf(key.slice(RAW_PREFIX.length))));
    let count = 0;
    // 1) 끝나지 않은 멀티파트 업로드 중단
    let next: { KeyMarker?: string; UploadIdMarker?: string } | null = {};
    while (next) {
      const page: ListMultipartUploadsCommandOutput = await this.s3.send(new ListMultipartUploadsCommand({ Bucket: this.bucket, Prefix: RAW_PREFIX, ...next }));
      for (const u of page.Uploads ?? []) {
        if (!(await orphan(u.Key!, u.Initiated!))) continue;
        await this.s3.send(new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: u.Key, UploadId: u.UploadId }));
        count++;
      }
      next = page.IsTruncated ? { KeyMarker: page.NextKeyMarker, UploadIdMarker: page.NextUploadIdMarker } : null;
    }
    // 2) 남은 .info / .part / 원본 오브젝트 삭제
    const stale: string[] = [];
    for (const o of await this.list(RAW_PREFIX)) if (await orphan(o.key, o.lastModified)) stale.push(o.key);
    await this.deleteKeys(stale);
    return count + stale.length;
  }

  private async list(prefix: string): Promise<{ key: string; lastModified: Date }[]> {
    const found: { key: string; lastModified: Date }[] = [];
    for await (const page of paginateListObjectsV2({ client: this.s3 }, { Bucket: this.bucket, Prefix: prefix })) {
      for (const o of page.Contents ?? []) found.push({ key: o.Key!, lastModified: o.LastModified! });
    }
    return found;
  }

  private async deleteKeys(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      const Objects = keys.slice(i, i + 1000).map((Key) => ({ Key }));
      await this.s3.send(new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects, Quiet: true } }));
    }
  }
}
