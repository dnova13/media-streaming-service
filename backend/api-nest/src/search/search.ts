import { Controller, Get, Injectable, Logger, OnApplicationBootstrap, Query } from '@nestjs/common';
import { z } from 'zod';
import type { Channel } from '../channel/channel';
import { intParam, Validate } from '../common/validation';
import { Db } from '../db/db.service';
import { Messaging } from '../messaging/messaging';
import { isListed, tagList, type Video } from '../video/video.model';
import { SearchEngine, type SearchDoc } from './search-engine';

const videoDoc = (v: Video, c: Channel | null): SearchDoc => ({
  id: v.id,
  title: v.title,
  description: v.description,
  tags: tagList(v),
  channelId: String(v.channelId),
  channelName: c?.name,
  channelHandle: c?.handle,
  durationSec: v.durationSec,
  viewCount: v.viewCount,
  publishedAt: v.publishedAt && Date.parse(v.publishedAt),
  thumbnailUrl: `/vod/${v.id}/thumbs/poster.jpg`,
});

const channelDoc = (c: Channel): SearchDoc => ({
  id: String(c.id),
  name: c.name,
  handle: c.handle,
  description: c.description,
  subscriberCount: c.subscriberCount,
});

/** search.index 이벤트 → 원본(PostgreSQL)을 다시 읽어 색인. 검색 인덱스는 사본이다 */
@Injectable()
export class SearchIndexer implements OnApplicationBootstrap {
  private readonly log = new Logger(SearchIndexer.name);

  constructor(
    private readonly engine: SearchEngine,
    private readonly db: Db,
    private readonly messaging: Messaging,
  ) {}

  async onApplicationBootstrap() {
    await this.engine.ensureIndexes().catch((e) => this.log.warn(`검색 엔진 초기화 실패 (검색 없이 계속 실행): ${e.message}`));
    await this.messaging.consume('EVENTS', 'api-search-index', 'search.index', (p) => {
      const e = p as { entity: string; id: string; op: string };
      if (e.entity === 'video') return this.indexVideo(e.id);
      if (e.entity === 'channel') return this.indexChannel(e.id);
      return Promise.resolve();
    });
  }

  /** 공개 목록에 나오는 영상만 색인한다 (일부 공개, 처리 중, 삭제는 제거) */
  private async indexVideo(id: string): Promise<void> {
    const video = await this.db.one<Video>('SELECT * FROM videos WHERE id = $1', [id]);
    if (!video || !isListed(video)) return this.engine.delete('videos', id);
    const channel = await this.db.one<Channel>('SELECT * FROM channels WHERE id = $1', [video.channelId]);
    return this.engine.upsert('videos', [videoDoc(video, channel)]);
  }

  private async indexChannel(id: string): Promise<void> {
    const channel = await this.db.one<Channel>('SELECT * FROM channels WHERE id = $1', [Number(id)]);
    return channel ? this.engine.upsert('channels', [channelDoc(channel)]) : this.engine.delete('channels', id);
  }
}

const searchSchema = z.object({ q: z.string({ message: '검색어가 필요합니다' }), type: z.string().default('videos'), page: intParam(0, 0, 10_000), limit: intParam(20, 1, 50) });

/** 검색은 API를 거친다: 공개 목록에 있는 것만 색인되어 있으므로 권한 필터가 인덱스 단계에서 강제된다 */
@Controller('api/search')
export class SearchController {
  constructor(private readonly engine: SearchEngine) {}

  @Get()
  search(@Query(new Validate(searchSchema)) q: z.infer<typeof searchSchema>) {
    return this.engine.search(q.type === 'channels' ? 'channels' : 'videos', q.q.slice(0, 100), q.limit, q.page * q.limit);
  }
}
