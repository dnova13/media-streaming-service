import { Body, Controller, Get, HttpCode, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Param, Post, Query } from '@nestjs/common';
import { Kafka, logLevel, type Producer } from 'kafkajs';
import { z } from 'zod';
import { Public } from '../common/auth';
import { repeat } from '../common/repeat';
import { seoulDate } from '../common/time';
import { intParam, Validate } from '../common/validation';
import { Valkey } from '../common/valkey';
import { config } from '../config';
import { Db } from '../db/db.service';
import { VideoQueryService } from '../video/video-query.service';

const VIEWS = 'views:video:';
const rankKey = () => `rank:videos:${seoulDate().replaceAll('-', '')}`;

/** 조회수 완충: 재생마다 DB에 쓰지 않고 Valkey INCR → 1분마다 PostgreSQL 반영 */
@Injectable()
export class ViewCounter implements OnApplicationBootstrap, OnModuleDestroy {
  private stop?: () => Promise<void>;

  constructor(
    private readonly valkey: Valkey,
    private readonly db: Db,
  ) {}

  onApplicationBootstrap() {
    this.stop = repeat('조회수 반영', 60_000, () => this.flush(), 30_000);
  }

  onModuleDestroy() {
    return this.stop?.();
  }

  async record(videoId: string): Promise<void> {
    const rank = rankKey();
    await this.valkey
      .pipeline()
      .incr(VIEWS + videoId)
      .zincrby(rank, 1, videoId)
      .expire(rank, 3 * 24 * 60 * 60)
      .exec();
  }

  flush(): Promise<void> {
    return this.valkey.withLock('views-flush', 120, async () => {
      for await (const keys of this.valkey.scanStream({ match: `${VIEWS}*`, count: 500 })) {
        for (const key of keys as string[]) {
          const n = Number(await this.valkey.getdel(key));
          if (n > 0) await this.db.run('UPDATE videos SET view_count = view_count + $2 WHERE id = $1', [key.slice(VIEWS.length), n]);
        }
      }
    });
  }

  trendingIds(limit: number): Promise<string[]> {
    return this.valkey.zrevrange(rankKey(), 0, limit - 1);
  }
}

const PLAYBACK_TYPES = new Set(['play', 'pause', 'seek', 'buffer', 'heartbeat', 'ended', 'leave']);

/** 3단계 분석 이벤트 → Kafka. analytics가 꺼져 있으면 받기만 하고 버린다 */
@Injectable()
export class Analytics implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(Analytics.name);
  private producer?: Producer;

  onApplicationBootstrap() {
    if (config.analytics.enabled) void this.connect(); // Kafka가 늦게 떠도 API는 먼저 시작한다
  }

  async onModuleDestroy() {
    await this.producer?.disconnect();
  }

  private async connect(): Promise<void> {
    const kafka = new Kafka({ clientId: 'mss-api-nest', brokers: config.analytics.kafka.split(','), logLevel: logLevel.ERROR, retry: { retries: 30 } });
    try {
      const admin = kafka.admin();
      await admin.connect();
      await admin.createTopics({ topics: ['playback.events', 'engagement.events'].map((topic) => ({ topic, numPartitions: 3, replicationFactor: 1 })) });
      await admin.disconnect();
      const producer = kafka.producer();
      await producer.connect();
      this.producer = producer;
      this.log.log('Kafka 연결');
    } catch (e) {
      this.log.warn(`Kafka 연결 실패 (분석 이벤트 없이 계속 실행): ${(e as Error).message}`);
    }
  }

  send(events: Record<string, unknown>[]): void {
    if (!this.producer) return;
    const messages = events.slice(0, 100).flatMap((e) => {
      if (e.type === undefined || e.type === null) return [];
      const type = String(e.type);
      return [{ topic: PLAYBACK_TYPES.has(type) ? 'playback.events' : 'engagement.events', key: String(e.videoId ?? e.targetId ?? type), value: JSON.stringify(e) }];
    });
    const topicMessages = [...new Set(messages.map((m) => m.topic))].map((topic) => ({ topic, messages: messages.filter((m) => m.topic === topic) }));
    if (topicMessages.length) this.producer.sendBatch({ topicMessages }).catch((e) => this.log.warn(`분석 이벤트 발행 실패: ${e.message}`));
  }
}

const trendingSchema = z.object({ limit: intParam(12, 1, 50) });
const eventsSchema = z.object({ events: z.array(z.record(z.string(), z.unknown())).default([]) });

@Controller('api')
export class StatsController {
  constructor(
    private readonly views: ViewCounter,
    private readonly query: VideoQueryService,
    private readonly analytics: Analytics,
  ) {}

  @Public()
  @Post('videos/:id/views')
  @HttpCode(202)
  view(@Param('id') id: string): Promise<void> {
    return this.views.record(id);
  }

  @Get('videos/trending')
  async trending(@Query(new Validate(trendingSchema)) q: z.infer<typeof trendingSchema>) {
    return this.query.byIds(await this.views.trendingIds(q.limit));
  }

  @Public()
  @Post('events')
  @HttpCode(202)
  events(@Body(new Validate(eventsSchema)) batch: z.infer<typeof eventsSchema>): void {
    this.analytics.send(batch.events);
  }
}
