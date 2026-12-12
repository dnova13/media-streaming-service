import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ChannelService } from '../channel/channel';
import { ApiException } from '../common/errors';
import { newVideoId } from '../common/ids';
import { Audience, TokenService, type IssuedToken } from '../common/token.service';
import { config } from '../config';
import { Db, type Sql } from '../db/db.service';
import { Messaging } from '../messaging/messaging';
import { publishLater } from '../outbox/outbox';
import { ObjectStorage, RAW_PREFIX } from '../storage/object-storage';
import { canUpload, joinTags, toVideoDto, type Video, type VideoDto, type Visibility } from './video.model';

export interface VideoInput {
  title?: string | null;
  description?: string | null;
  tags?: string[] | null;
  visibility?: Visibility | null;
}

/** 영상 생성·수정·삭제와 처리 상태 변경 */
@Injectable()
export class VideoService implements OnApplicationBootstrap {
  private readonly log = new Logger(VideoService.name);

  constructor(
    private readonly db: Db,
    private readonly channels: ChannelService,
    private readonly tokens: TokenService,
    private readonly storage: ObjectStorage,
    private readonly messaging: Messaging,
  ) {}

  async onApplicationBootstrap() {
    this.messaging.subscribe('transcode.progress', (p) => {
      const { videoId, percent } = p as { videoId: string; percent: number };
      return this.onTranscodeProgress(videoId, percent);
    });
    await this.messaging.consume('TRANSCODE', 'api-transcode-done', 'transcode.done', (p) => {
      const d = p as { videoId: string; status: string; durationSec?: number; error?: string };
      return this.onTranscodeDone(d.videoId, d.status === 'READY', d.durationSec ?? null, d.error ?? null);
    });
  }

  async create(ownerId: number, input: Required<{ [K in keyof VideoInput]: NonNullable<VideoInput[K]> }>): Promise<{ video: Video; uploadToken: IssuedToken }> {
    const channel = await this.channels.byOwner(ownerId);
    const video = (await this.db.one<Video>(
      `INSERT INTO videos (id, channel_id, owner_id, title, description, tags, visibility, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'UPLOAD_PENDING') RETURNING *`,
      [newVideoId(), channel.id, ownerId, input.title.trim(), input.description.slice(0, 5000), joinTags(input.tags), input.visibility],
    ))!;
    return { video, uploadToken: await this.uploadToken(video) };
  }

  /** 이어 올리기용 업로드 토큰 재발급 */
  async reissueUploadToken(ownerId: number, videoId: string): Promise<IssuedToken> {
    const video = await this.owned(ownerId, videoId);
    if (!canUpload(video)) throw ApiException.badRequest(`업로드할 수 없는 상태입니다: ${video.status}`);
    return this.uploadToken(video);
  }

  /** 넘기지 않은 항목은 그대로 둔다 */
  update(ownerId: number, videoId: string, input: VideoInput): Promise<Video> {
    return this.db.tx(async (tx) => {
      await this.owned(ownerId, videoId, tx);
      const video = (await tx.one<Video>(
        `UPDATE videos SET title = COALESCE($2, title), description = COALESCE($3, description), tags = COALESCE($4, tags),
           visibility = COALESCE($5, visibility), updated_at = now() WHERE id = $1 RETURNING *`,
        [
          videoId,
          input.title?.trim().slice(0, 100) || null,
          input.description?.slice(0, 5000) ?? null,
          input.tags ? joinTags(input.tags) : null,
          input.visibility ?? null,
        ],
      ))!;
      await this.index(tx, videoId, 'upsert');
      return video;
    });
  }

  async delete(ownerId: number, videoId: string): Promise<void> {
    const video = await this.db.tx(async (tx) => {
      const v = await this.owned(ownerId, videoId, tx);
      await tx.run('DELETE FROM videos WHERE id = $1', [videoId]);
      await this.index(tx, videoId, 'delete');
      return v;
    });
    // 파일을 못 지워도 삭제는 성공으로 본다 (찌꺼기는 주기 청소가 처리)
    try {
      await this.storage.deletePrefix(`vod/${videoId}/`);
      await this.storage.deletePrefix(`${RAW_PREFIX}${videoId}`);
      if (video.sourceKey) await this.storage.delete(video.sourceKey); // 라이브 녹화본은 live-archive/ 에 있다
    } catch (e) {
      this.log.warn(`영상 파일 삭제 실패 ${videoId}: ${(e as Error).message}`);
    }
  }

  async studioList(ownerId: number, page: number, size: number): Promise<VideoDto[]> {
    const channel = await this.channels.byOwner(ownerId);
    const videos = await this.db.query<Video>('SELECT * FROM videos WHERE owner_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3', [ownerId, size, page * size]);
    return videos.map((v) => toVideoDto(v, channel, true));
  }

  /** 라이브 녹화본을 VOD로 등록하고 변환을 요청한다 */
  async createFromArchive(tx: Sql, v: { channelId: number; ownerId: number; sessionId: number; title: string; sourceKey: string }): Promise<string> {
    const id = newVideoId();
    await tx.run(
      `INSERT INTO videos (id, channel_id, owner_id, title, visibility, status, source_key, live_session_id)
       VALUES ($1, $2, $3, $4, 'PUBLIC', 'UPLOADED', $5, $6)`,
      [id, v.channelId, v.ownerId, v.title.slice(0, 100), v.sourceKey, v.sessionId],
    );
    await this.requestTranscode(tx, id, v.sourceKey);
    return id;
  }

  /** 업로드 완료 → 변환 요청 (아웃박스, 같은 트랜잭션) */
  requestTranscode(tx: Sql, videoId: string, sourceKey: string): Promise<void> {
    return publishLater(tx, 'transcode.request', { videoId, sourceKey });
  }

  private async onTranscodeProgress(videoId: string, percent: number): Promise<void> {
    await this.db.run(
      "UPDATE videos SET status = 'TRANSCODING', transcode_progress = $2, updated_at = now() WHERE id = $1 AND status IN ('UPLOADED', 'TRANSCODING')",
      [videoId, Math.min(100, Math.max(0, Math.trunc(percent)))],
    );
  }

  private async onTranscodeDone(videoId: string, ready: boolean, durationSec: number | null, error: string | null): Promise<void> {
    if (!ready) {
      await this.db.run(
        "UPDATE videos SET status = 'FAILED', failed_at = now(), failure_reason = $2, updated_at = now() WHERE id = $1 AND status <> 'READY'",
        [videoId, error?.slice(0, 1000) ?? null],
      );
      return;
    }
    const removeSource = !config.storage.keepOriginal;
    const video = await this.db.tx(async (tx) => {
      // 이미 READY면 바뀌는 줄이 없다 (같은 메시지를 두 번 받아도 한 번만 처리)
      const v = await tx.one<Video>(
        `UPDATE videos SET status = 'READY', transcode_progress = 100, duration_sec = $2, published_at = COALESCE(published_at, now()),
           source_deleted = source_deleted OR ($3 AND source_key IS NOT NULL), updated_at = now()
         WHERE id = $1 AND status <> 'READY' RETURNING *`,
        [videoId, durationSec, removeSource],
      );
      if (v) await this.index(tx, videoId, 'upsert');
      return v;
    });
    if (removeSource && video?.sourceKey) {
      await this.storage.delete(video.sourceKey).catch((e) => this.log.warn(`원본 삭제 실패 ${videoId}: ${e.message}`));
    }
  }

  private async owned(ownerId: number, videoId: string, sql: Sql = this.db): Promise<Video> {
    const video = await sql.one<Video>('SELECT * FROM videos WHERE id = $1', [videoId]);
    if (!video) throw ApiException.notFound('영상');
    if (video.ownerId !== ownerId) throw ApiException.forbidden();
    return video;
  }

  private uploadToken(video: Video): Promise<IssuedToken> {
    return this.tokens.issue(Audience.UPLOAD, String(video.ownerId), config.jwt.uploadTtl, { vid: video.id });
  }

  private index(tx: Sql, videoId: string, op: 'upsert' | 'delete'): Promise<void> {
    return publishLater(tx, 'search.index', { entity: 'video', id: videoId, op });
  }
}
