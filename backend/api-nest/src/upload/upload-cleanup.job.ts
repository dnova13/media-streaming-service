import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { repeat } from '../common/repeat';
import { Valkey } from '../common/valkey';
import { config } from '../config';
import { Db } from '../db/db.service';
import { ObjectStorage } from '../storage/object-storage';
import type { Video } from '../video/video.model';
import { TusdClient } from './tusd.client';

const MINUTE_MS = 60_000;

/** docs/backend.md 3절 "파일 수명 정책" */
@Injectable()
export class UploadCleanupJob implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(UploadCleanupJob.name);
  private stop?: () => Promise<void>;

  constructor(
    private readonly db: Db,
    private readonly tusd: TusdClient,
    private readonly storage: ObjectStorage,
    private readonly valkey: Valkey,
  ) {}

  onApplicationBootstrap() {
    this.stop = repeat('미완료 업로드 만료', 30 * MINUTE_MS, () => this.expireStaleUploads(), MINUTE_MS);
  }

  onModuleDestroy() {
    return this.stop?.();
  }

  /** 미완료 업로드 만료: 활동 없이 idleExpire, 또는 생성 후 maxAge */
  expireStaleUploads(): Promise<void> {
    return this.valkey.withLock('upload-expire', 600, async () => {
      const stale = await this.db.query<Video>(
        `SELECT * FROM videos WHERE status IN ('UPLOAD_PENDING', 'UPLOADING')
           AND (last_activity_at < now() - make_interval(secs => $1) OR created_at < now() - make_interval(secs => $2))`,
        [config.upload.idleExpire, config.upload.maxAge],
      );
      for (const v of stale) {
        if (v.tusUploadId && !(await this.tusd.terminate(v.tusUploadId))) continue;
        await this.db.run(
          "UPDATE videos SET status = 'UPLOAD_EXPIRED', tus_upload_id = NULL, updated_at = now() WHERE id = $1 AND status IN ('UPLOAD_PENDING', 'UPLOADING')",
          [v.id],
        );
      }
      if (stale.length) this.log.log(`미완료 업로드 ${stale.length}건 만료 처리`);
    });
  }

  /** 변환 실패 원본: failedRetention 동안 재시도용으로 보관 후 삭제 */
  @Cron('0 30 3 * * *')
  cleanupFailedSources(): Promise<void> {
    return this.valkey.withLock('upload-failed-cleanup', 1800, async () => {
      const failed = await this.db.query<Video>(
        "SELECT * FROM videos WHERE status = 'FAILED' AND NOT source_deleted AND failed_at < now() - make_interval(secs => $1)",
        [config.upload.failedRetention],
      );
      for (const v of failed) {
        try {
          if (v.sourceKey) await this.storage.delete(v.sourceKey);
          await this.db.run('UPDATE videos SET source_deleted = TRUE WHERE id = $1', [v.id]);
        } catch (e) {
          this.log.warn(`실패 원본 삭제 실패 ${v.id}: ${(e as Error).message}`); // 다음 날 다시 시도한다
        }
      }
    });
  }

  /** DB에 없는 찌꺼기 업로드 정리 (주 1회) */
  @Cron('0 0 5 * * SUN')
  cleanupOrphans(): Promise<void> {
    return this.valkey.withLock('upload-orphan-cleanup', 3600, async () => {
      const olderThan = new Date(Date.now() - config.upload.maxAge * 1000);
      const count = await this.storage.cleanupOrphanUploads(
        olderThan,
        async (id) => !!(await this.db.one("SELECT 1 FROM videos WHERE id = $1 AND status <> 'UPLOAD_EXPIRED'", [id])),
      );
      this.log.log(`찌꺼기 업로드 ${count}건 정리`);
    });
  }
}
