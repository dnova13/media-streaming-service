import { Injectable } from '@nestjs/common';
import type { Channel } from '../channel/channel';
import { ApiException } from '../common/errors';
import { Db } from '../db/db.service';
import { LISTED, toVideoDto, type Video, type VideoDto } from './video.model';

export interface VideoPage {
  items: VideoDto[];
  nextCursor: string | null;
}

/** 공개 목록과 상세 조회 */
@Injectable()
export class VideoQueryService {
  constructor(private readonly db: Db) {}

  /** 최신순: (publishedAt, id) 커서 페이지네이션 */
  async latest(limit: number, cursor?: string, channelId?: number): Promise<VideoPage> {
    const [time, id] = parseCursor(cursor);
    const items = await this.db.query<Video>(
      `SELECT * FROM videos WHERE ${LISTED}
         AND ($1::bigint IS NULL OR channel_id = $1)
         AND ($2::timestamptz IS NULL OR (published_at, id) < ($2, $3))
       ORDER BY published_at DESC, id DESC LIMIT $4`,
      [channelId ?? null, time, id, limit + 1],
    );
    const page = items.slice(0, limit);
    const last = page.at(-1);
    return { items: await this.toDtos(page), nextCursor: items.length > limit && last ? `${last.publishedAt}|${last.id}` : null };
  }

  async popular(page: number, limit: number): Promise<VideoPage> {
    const items = await this.db.query<Video>(`SELECT * FROM videos WHERE ${LISTED} ORDER BY view_count DESC, id DESC LIMIT $1 OFFSET $2`, [limit, page * limit]);
    return { items: await this.toDtos(items), nextCursor: items.length === limit ? String(page + 1) : null };
  }

  /** 받은 순서대로 돌려주고, 공개 목록에 없는 영상은 뺀다 */
  async byIds(ids: string[]): Promise<VideoDto[]> {
    const items = await this.db.query<Video>(`SELECT * FROM videos WHERE id = ANY($1) AND ${LISTED}`, [ids]);
    const byId = new Map(items.map((v) => [v.id, v]));
    return this.toDtos(ids.flatMap((id) => byId.get(id) ?? []));
  }

  /** 상세: READY인 공개/일부 공개 영상, 또는 소유자 */
  async detail(id: string, viewerId: number | null): Promise<VideoDto> {
    const video = await this.db.one<Video>('SELECT * FROM videos WHERE id = $1', [id]);
    const owner = !!video && video.ownerId === viewerId;
    if (!video || (!owner && video.status !== 'READY')) throw ApiException.notFound('영상');
    return toVideoDto(video, await this.db.one<Channel>('SELECT * FROM channels WHERE id = $1', [video.channelId]), owner);
  }

  private async toDtos(items: Video[]): Promise<VideoDto[]> {
    const channels = await this.db.query<Channel>('SELECT * FROM channels WHERE id = ANY($1)', [[...new Set(items.map((v) => v.channelId))]]);
    const byId = new Map(channels.map((c) => [c.id, c]));
    return items.map((v) => toVideoDto(v, byId.get(v.channelId)));
  }
}

function parseCursor(cursor?: string): [string | null, string | null] {
  if (!cursor?.trim()) return [null, null];
  const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\|(.+)$/.exec(cursor);
  if (!m || Number.isNaN(Date.parse(m[1]!))) throw ApiException.badRequest('잘못된 커서');
  return [m[1]!, m[2]!];
}
