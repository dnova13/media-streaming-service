import { Body, Controller, Delete, Get, Injectable, OnApplicationBootstrap, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { ChannelService, roomOf } from '../channel/channel';
import { UserId } from '../common/auth';
import { intParam, Validate } from '../common/validation';
import { Valkey } from '../common/valkey';
import { Db } from '../db/db.service';
import { Messaging } from '../messaging/messaging';
import { publishLater } from '../outbox/outbox';

/** contracts/chat-protocol 의 ChatMessage (NATS chat.room.* / chat.persist 페이로드) */
interface ChatMessage {
  id: string;
  room: string;
  userId: string;
  name: string;
  text: string;
  ts: number;
}

/** chat.control.{room} 페이로드 (= chat-protocol SystemData) */
interface ChatControl {
  code: 'BAN' | 'UNBAN' | 'SLOW_MODE' | 'CLEAR' | 'DELETE';
  userId?: string;
  seconds?: number;
  messageId?: string;
}

const banKey = (room: string, userId: string) => `ban:chat:${room}:${userId}`;
const slowKey = (room: string) => `slow:chat:${room}`;

/** 채팅 관리: 방송 채널 소유자만. Valkey에 상태를 쓰고 chat.control로 모든 채팅 서버에 알린다 */
@Injectable()
export class ChatAdminService implements OnApplicationBootstrap {
  constructor(
    private readonly db: Db,
    private readonly valkey: Valkey,
    private readonly channels: ChannelService,
    private readonly messaging: Messaging,
  ) {}

  async onApplicationBootstrap() {
    // 같은 id는 한 번만 저장한다
    await this.messaging.consume('CHAT_PERSIST', 'api-chat-persist', 'chat.persist', async (p) => {
      const m = p as ChatMessage;
      await this.db.run('INSERT INTO chat_messages (id, room, user_id, name, text, ts) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING', [
        m.id,
        m.room,
        m.userId,
        m.name.slice(0, 50),
        m.text.slice(0, 300),
        m.ts,
      ]);
    });
  }

  async ban(ownerId: number, userId: string, seconds: number) {
    const room = await this.ownRoom(ownerId);
    if (seconds > 0) await this.valkey.set(banKey(room, userId), '1', 'EX', seconds);
    else await this.valkey.set(banKey(room, userId), '1');
    await this.control(room, { code: 'BAN', userId, seconds });
  }

  async unban(ownerId: number, userId: string) {
    const room = await this.ownRoom(ownerId);
    await this.valkey.del(banKey(room, userId));
    await this.control(room, { code: 'UNBAN', userId });
  }

  async slowMode(ownerId: number, seconds: number) {
    const room = await this.ownRoom(ownerId);
    if (seconds > 0) await this.valkey.set(slowKey(room), String(seconds));
    else await this.valkey.del(slowKey(room));
    await this.control(room, { code: 'SLOW_MODE', seconds });
  }

  async clear(ownerId: number) {
    await this.control(await this.ownRoom(ownerId), { code: 'CLEAR' });
  }

  async deleteMessage(ownerId: number, messageId: string) {
    const room = await this.ownRoom(ownerId);
    await this.db.tx(async (tx) => {
      await tx.run('UPDATE chat_messages SET deleted = TRUE WHERE id = $1 AND room = $2', [messageId, room]);
      await publishLater(tx, `chat.control.${room}`, { code: 'DELETE', messageId } satisfies ChatControl);
    });
  }

  recent(room: string, limit: number): Promise<ChatMessage[]> {
    return this.db.query<ChatMessage>(
      `SELECT * FROM (SELECT id, room, user_id, name, text, ts FROM chat_messages WHERE room = $1 AND NOT deleted ORDER BY ts DESC LIMIT $2) recent ORDER BY ts`,
      [room, limit],
    );
  }

  private async ownRoom(ownerId: number) {
    return roomOf(await this.channels.byOwner(ownerId));
  }

  private control(room: string, control: ChatControl) {
    return publishLater(this.db, `chat.control.${room}`, { ...control });
  }
}

const seconds = (max: number) => z.number({ message: '숫자여야 합니다' }).int().transform((n) => Math.min(max, Math.max(0, n)));
const banSchema = z.object({ userId: z.string().min(1, '비워 둘 수 없습니다'), seconds: seconds(2 ** 31 - 1).default(0) });
const slowSchema = z.object({ seconds: seconds(300) });
const recentSchema = z.object({ limit: intParam(50, 1, 200) });

@Controller('api')
export class ChatController {
  constructor(private readonly service: ChatAdminService) {}

  /** 입장할 때 보여줄 최근 채팅 */
  @Get('chat/:room/recent')
  recent(@Param('room') room: string, @Query(new Validate(recentSchema)) q: z.infer<typeof recentSchema>) {
    return this.service.recent(room, q.limit);
  }

  @Post('studio/chat/ban')
  ban(@UserId() userId: number, @Body(new Validate(banSchema)) req: z.infer<typeof banSchema>) {
    return this.service.ban(userId, req.userId, req.seconds);
  }

  @Post('studio/chat/unban')
  unban(@UserId() userId: number, @Body(new Validate(banSchema)) req: z.infer<typeof banSchema>) {
    return this.service.unban(userId, req.userId);
  }

  @Post('studio/chat/slow')
  slow(@UserId() userId: number, @Body(new Validate(slowSchema)) req: z.infer<typeof slowSchema>) {
    return this.service.slowMode(userId, req.seconds);
  }

  @Post('studio/chat/clear')
  clear(@UserId() userId: number) {
    return this.service.clear(userId);
  }

  @Delete('studio/chat/messages/:messageId')
  delete(@UserId() userId: number, @Param('messageId') messageId: string) {
    return this.service.deleteMessage(userId, messageId);
  }
}
