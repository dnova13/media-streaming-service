import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { BlockList, isIP } from 'node:net';
import { roomOf, type Channel } from '../channel/channel';
import { ApiException } from '../common/errors';
import { newSecret } from '../common/ids';
import { seoulDate } from '../common/time';
import { Valkey } from '../common/valkey';
import { Db, type Sql } from '../db/db.service';
import { Messaging } from '../messaging/messaging';
import { publishLater } from '../outbox/outbox';
import { VideoService } from '../video/video.service';

const VIEWER_WINDOW_MS = 60_000;

/** MediaMTX 외부 HTTP 인증 요청 (authHTTPAddress) */
export interface MediaMtxAuthRequest {
  action?: string;
  path?: string;
  ip?: string;
}

interface LiveSession {
  id: number;
  channelId: number;
  title: string;
  startedAt: string;
  archiveVideoId: string | null;
}

const INTERNAL = new BlockList();
for (const [net, prefix] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) INTERNAL.addSubnet(net, prefix);
INTERNAL.addAddress('::1', 'ipv6');

export function isInternalIp(ip?: string): boolean {
  const addr = ip?.replace(/^::ffff:/, '') ?? '';
  const version = isIP(addr);
  return version !== 0 && INTERNAL.check(addr, version === 6 ? 'ipv6' : 'ipv4');
}

/** MediaMTX 경로 "live/{streamKey}" */
export const streamKeyOf = (path?: string): string | null => /^\/?live\/(.+)$/.exec(path ?? '')?.[1] ?? null;

const titleOf = (c: Channel) => c.liveTitle.trim() || `${c.name}의 방송`;

@Injectable()
export class LiveService implements OnApplicationBootstrap {
  private readonly log = new Logger(LiveService.name);

  constructor(
    private readonly db: Db,
    private readonly valkey: Valkey,
    private readonly videos: VideoService,
    private readonly messaging: Messaging,
  ) {}

  async onApplicationBootstrap() {
    await this.messaging.consume('EVENTS', 'api-live-archived', 'live.archived', (p) => {
      const e = p as { sessionId: string; sourceKey: string };
      return this.onArchived(Number(e.sessionId), e.sourceKey);
    });
  }

  /** publish는 스트림 키가 맞아야 하고, read(라이브 트랜스코더가 읽는 것)는 내부 네트워크에서만 허용한다 */
  async authorize(req: MediaMtxAuthRequest): Promise<boolean> {
    if (req.action === 'publish') return !!(await this.channelOf(this.db, req.path));
    return isInternalIp(req.ip);
  }

  onReady(path: string): Promise<void> {
    return this.db.tx(async (tx) => {
      const channel = await this.channelOf(tx, path);
      // 이미 방송 중이면 바뀌는 줄이 없다
      if (!channel || !(await tx.run('UPDATE channels SET is_live = TRUE, live_started_at = now() WHERE id = $1 AND NOT is_live', [channel.id]))) return;
      const session = (await tx.one<LiveSession>('INSERT INTO live_sessions (channel_id, title) VALUES ($1, $2) RETURNING *', [channel.id, titleOf(channel)]))!;
      await publishLater(tx, 'live.started', { channelId: String(channel.id), sessionId: String(session.id), streamPath: path });
      this.log.log(`방송 시작: 채널 ${channel.id} 세션 ${session.id}`);
    });
  }

  async onNotReady(path: string): Promise<void> {
    const ended = await this.db.tx(async (tx) => {
      const channel = await this.channelOf(tx, path);
      if (!channel) return null;
      await tx.run('UPDATE channels SET is_live = FALSE WHERE id = $1', [channel.id]);
      const session = await tx.one<LiveSession>(
        `UPDATE live_sessions SET ended_at = now()
         WHERE id = (SELECT id FROM live_sessions WHERE channel_id = $1 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1) RETURNING *`,
        [channel.id],
      );
      if (!session) return null;
      await publishLater(tx, 'live.ended', { channelId: String(channel.id), sessionId: String(session.id) });
      this.log.log(`방송 종료: 채널 ${channel.id} 세션 ${session.id}`);
      return channel;
    });
    if (ended) await this.valkey.del(`live:viewers:${ended.id}`);
  }

  /** live.archived: 녹화본을 VOD로 등록 */
  private onArchived(sessionId: number, sourceKey: string): Promise<void> {
    return this.db.tx(async (tx) => {
      const session = await tx.one<LiveSession>('SELECT * FROM live_sessions WHERE id = $1 FOR UPDATE', [sessionId]);
      if (!session || session.archiveVideoId) return; // 같은 메시지를 두 번 받아도 한 번만 등록
      const channel = await tx.one<Channel>('SELECT * FROM channels WHERE id = $1', [session.channelId]);
      if (!channel) return;
      const title = `${session.title} (${seoulDate(new Date(session.startedAt))})`;
      const videoId = await this.videos.createFromArchive(tx, { channelId: channel.id, ownerId: channel.ownerId, sessionId, title, sourceKey });
      await tx.run('UPDATE live_sessions SET archive_video_id = $2 WHERE id = $1', [sessionId, videoId]);
    });
  }

  async liveChannels() {
    const channels = await this.db.query<Channel>('SELECT * FROM channels WHERE is_live ORDER BY live_started_at DESC');
    return Promise.all(channels.map((c) => this.toDto(c)));
  }

  async byHandle(handle: string) {
    const channel = await this.db.one<Channel>('SELECT * FROM channels WHERE handle = $1', [handle]);
    if (!channel) throw ApiException.notFound('채널');
    return this.toDto(channel);
  }

  /** 시청자 하트비트 → 최근 60초 안의 시청자 수 */
  async heartbeat(channelId: number, viewerId: string): Promise<number> {
    await this.valkey.zadd(`live:viewers:${channelId}`, Date.now(), viewerId.slice(0, 64));
    return this.viewers(channelId);
  }

  async rotateKey(ownerId: number): Promise<Channel> {
    const channel = await this.db.one<Channel>('UPDATE channels SET stream_key = $2 WHERE owner_id = $1 AND NOT is_live RETURNING *', [ownerId, newSecret()]);
    if (!channel) throw ApiException.badRequest('방송 중에는 스트림 키를 바꿀 수 없습니다');
    return channel;
  }

  async updateTitle(ownerId: number, title: string): Promise<Channel> {
    const channel = await this.db.one<Channel>('UPDATE channels SET live_title = $2 WHERE owner_id = $1 RETURNING *', [ownerId, title.trim().slice(0, 100)]);
    if (!channel) throw ApiException.notFound('채널');
    return channel;
  }

  private async viewers(channelId: number): Promise<number> {
    const key = `live:viewers:${channelId}`;
    await this.valkey.zremrangebyscore(key, 0, Date.now() - VIEWER_WINDOW_MS);
    return this.valkey.zcard(key);
  }

  private async toDto(c: Channel) {
    return {
      channelId: String(c.id),
      handle: c.handle,
      channelName: c.name,
      isLive: c.isLive,
      title: titleOf(c),
      startedAt: c.isLive ? c.liveStartedAt : null,
      viewers: c.isLive ? await this.viewers(c.id) : 0,
      room: roomOf(c),
      playbackUrl: c.isLive ? `/live/${c.id}/master.m3u8` : null,
    };
  }

  private async channelOf(sql: Sql, path?: string): Promise<Channel | null> {
    const key = streamKeyOf(path);
    return key ? sql.one<Channel>('SELECT * FROM channels WHERE stream_key = $1', [key]) : null;
  }
}
