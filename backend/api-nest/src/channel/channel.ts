import { Body, Controller, Delete, Get, Injectable, Param, Patch, Put } from '@nestjs/common';
import { z } from 'zod';
import { OptionalUserId, UserId } from '../common/auth';
import { ApiException } from '../common/errors';
import { newSecret } from '../common/ids';
import { longId, Validate } from '../common/validation';
import { Db, type Sql } from '../db/db.service';
import { publishLater } from '../outbox/outbox';

export interface Channel {
  id: number;
  ownerId: number;
  handle: string;
  name: string;
  description: string;
  streamKey: string;
  subscriberCount: number;
  isLive: boolean;
  liveTitle: string;
  liveStartedAt: string | null;
  createdAt: string;
}

/** 채팅 방 이름 (contracts/chat-protocol) */
export const roomOf = (c: Channel) => `ch_${c.id}`;

const toDto = (c: Channel) => ({
  id: String(c.id),
  handle: c.handle,
  name: c.name,
  description: c.description,
  subscriberCount: c.subscriberCount,
  isLive: c.isLive,
  liveTitle: c.liveTitle,
});

const updateSchema = z.object({ name: z.string().nullish(), description: z.string().nullish() });

@Injectable()
export class ChannelService {
  constructor(private readonly db: Db) {}

  /** 회원가입 트랜잭션 안에서 호출한다. 핸들이 겹치면 가입 전체가 취소된다 */
  async create(tx: Sql, ownerId: number, handle: string, name: string): Promise<void> {
    const channel = await tx.one<{ id: number }>(
      'INSERT INTO channels (owner_id, handle, name, stream_key) VALUES ($1, $2, $3, $4) ON CONFLICT (handle) DO NOTHING RETURNING id',
      [ownerId, handle, name, newSecret()],
    );
    if (!channel) throw ApiException.conflict('HANDLE_TAKEN', '이미 사용 중인 핸들입니다');
    await this.index(tx, channel.id);
  }

  async byHandle(handle: string): Promise<Channel> {
    return found(await this.db.one<Channel>('SELECT * FROM channels WHERE handle = $1', [handle]));
  }

  async byOwner(userId: number, sql: Sql = this.db): Promise<Channel> {
    return found(await sql.one<Channel>('SELECT * FROM channels WHERE owner_id = $1', [userId]));
  }

  update(userId: number, name?: string | null, description?: string | null): Promise<Channel> {
    return this.db.tx(async (tx) => {
      const channel = found(
        await tx.one<Channel>('UPDATE channels SET name = COALESCE($2, name), description = COALESCE($3, description) WHERE owner_id = $1 RETURNING *', [
          userId,
          name?.trim().slice(0, 50) || null,
          description?.slice(0, 5000) ?? null,
        ]),
      );
      await this.index(tx, channel.id);
      return channel;
    });
  }

  async isSubscribed(userId: number, channelId: number): Promise<boolean> {
    return !!(await this.db.one('SELECT 1 FROM subscriptions WHERE user_id = $1 AND channel_id = $2', [userId, channelId]));
  }

  subscribe(userId: number, channelId: number): Promise<void> {
    return this.db.tx(async (tx) => {
      const channel = found(await tx.one<Channel>('SELECT * FROM channels WHERE id = $1', [channelId]));
      if (channel.ownerId === userId) throw ApiException.badRequest('자기 채널은 구독할 수 없습니다');
      const added = await tx.run('INSERT INTO subscriptions (user_id, channel_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, channelId]);
      if (added) await tx.run('UPDATE channels SET subscriber_count = subscriber_count + 1 WHERE id = $1', [channelId]);
    });
  }

  unsubscribe(userId: number, channelId: number): Promise<void> {
    return this.db.tx(async (tx) => {
      const removed = await tx.run('DELETE FROM subscriptions WHERE user_id = $1 AND channel_id = $2', [userId, channelId]);
      if (removed) await tx.run('UPDATE channels SET subscriber_count = subscriber_count - 1 WHERE id = $1', [channelId]);
    });
  }

  private index(tx: Sql, channelId: number) {
    return publishLater(tx, 'search.index', { entity: 'channel', id: String(channelId), op: 'upsert' });
  }
}

function found(channel: Channel | null): Channel {
  if (!channel) throw ApiException.notFound('채널');
  return channel;
}

@Controller('api')
export class ChannelController {
  constructor(
    private readonly service: ChannelService,
    private readonly db: Db,
  ) {}

  @Get('channels/:handle')
  async channel(@Param('handle') handle: string) {
    return toDto(await this.service.byHandle(handle));
  }

  @Get('channels/:id/subscription')
  async subscription(@OptionalUserId() userId: number | null, @Param('id', longId) id: number) {
    return { subscribed: userId !== null && (await this.service.isSubscribed(userId, id)) };
  }

  @Put('channels/:id/subscription')
  subscribe(@UserId() userId: number, @Param('id', longId) id: number) {
    return this.service.subscribe(userId, id);
  }

  @Delete('channels/:id/subscription')
  unsubscribe(@UserId() userId: number, @Param('id', longId) id: number) {
    return this.service.unsubscribe(userId, id);
  }

  @Patch('studio/channel')
  async update(@UserId() userId: number, @Body(new Validate(updateSchema)) req: z.infer<typeof updateSchema>) {
    return toDto(await this.service.update(userId, req.name, req.description));
  }

  @Get('me')
  async me(@UserId() userId: number) {
    const user = await this.db.one<{ email: string; displayName: string }>('SELECT email, display_name FROM users WHERE id = $1', [userId]);
    if (!user) throw ApiException.unauthorized();
    return { userId: String(userId), email: user.email, displayName: user.displayName, channel: toDto(await this.service.byOwner(userId)) };
  }
}
