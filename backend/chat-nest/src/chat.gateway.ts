import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OnGatewayConnection, OnGatewayDisconnect, WebSocketGateway } from '@nestjs/websockets';
import { randomBytes } from 'node:crypto';
import { JSONCodec, Subscription } from 'nats';
import { WebSocket, RawData } from 'ws';
import { AuthService, ChatUser } from './auth.service';
import { config } from './config';
import { InfraService } from './infra.service';
import { metrics } from './metrics';
import {
  ChatMessage, Envelope, MAX_BATCH_SIZE, MAX_ROOMS_PER_CONN, ROOM_PATTERN, SystemData,
  VERSION, encode, errorFrame, normalizeText,
} from './protocol';

const AUTH_TIMEOUT_MS = 10_000;
const IDLE_TIMEOUT_MS = 60_000;
const MAX_BUFFERED = 1 << 20; // 느린 클라이언트: 1MB 이상 밀리면 끊는다

interface Client {
  ws: WebSocket;
  authed: boolean;
  user: ChatUser | null;
  rooms: Set<string>;
  queue: Promise<void>; // 받은 순서대로 하나씩 처리한다 (chat-go와 동일)
  idleTimer?: NodeJS.Timeout;
}

interface Room {
  members: Set<Client>;
  subs: Subscription[];
  pending: ChatMessage[];
}

const jc = JSONCodec();

/**
 * 상태 없는 게이트웨이. chat-go와 같은 프로토콜, 같은 NATS subject, 같은 Valkey 키를 쓴다.
 * @nestjs/platform-ws 의 순수 WebSocket (Socket.IO 아님)
 */
@WebSocketGateway({ path: '/ws' })
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(ChatGateway.name);
  private readonly clients = new Map<WebSocket, Client>();
  private readonly rooms = new Map<string, Room>();
  private batchTimer?: NodeJS.Timeout;

  constructor(private readonly auth: AuthService, private readonly infra: InfraService) {}

  onModuleInit() {
    this.batchTimer = setInterval(() => this.flush(), config.batchIntervalMs);
  }

  onModuleDestroy() {
    clearInterval(this.batchTimer);
  }

  handleConnection(ws: WebSocket) {
    const client: Client = { ws, authed: false, user: null, rooms: new Set(), queue: Promise.resolve() };
    this.clients.set(ws, client);
    metrics.connections.inc();
    const authTimer = setTimeout(() => {
      if (!client.authed) ws.close(1008, 'auth required');
    }, AUTH_TIMEOUT_MS);
    this.resetIdle(client);
    ws.on('message', (raw: RawData) => {
      this.resetIdle(client);
      client.queue = client.queue.then(() => this.onMessage(client, raw)).catch((e) => {
        this.log.error(`메시지 처리 실패: ${e}`);
        this.send(client, errorFrame(undefined, 'INTERNAL', '처리 중 오류가 발생했습니다'));
      });
    });
    ws.once('close', () => clearTimeout(authTimer));
  }

  handleDisconnect(ws: WebSocket) {
    const client = this.clients.get(ws);
    if (!client) return;
    clearTimeout(client.idleTimer);
    for (const room of client.rooms) this.leave(client, room);
    this.clients.delete(ws);
    metrics.connections.dec();
  }

  private resetIdle(client: Client) {
    clearTimeout(client.idleTimer);
    client.idleTimer = setTimeout(() => client.ws.terminate(), IDLE_TIMEOUT_MS);
  }

  private async onMessage(client: Client, raw: RawData) {
    if (!this.clients.has(client.ws)) return; // 차례를 기다리는 동안 끊긴 연결
    if (raw.toString().length > 8 * 1024) {
      client.ws.close(1009, 'message too big');
      return;
    }
    let env: Envelope<any>;
    try {
      env = JSON.parse(raw.toString());
    } catch {
      return this.send(client, errorFrame(undefined, 'BAD_REQUEST', '잘못된 메시지 형식입니다'));
    }
    if (!client.authed) return this.authenticate(client, env);
    if (env.v !== VERSION) return this.send(client, errorFrame(env.id, 'BAD_REQUEST', '잘못된 메시지 형식입니다'));

    switch (env.type) {
      case 'ping':
        return this.send(client, encode('pong', { ref: env.id }));
      case 'room.join':
        return this.join(client, env);
      case 'room.leave':
        if (env.room) this.leave(client, env.room);
        return this.send(client, encode('room.left', { room: env.room, ref: env.id }));
      case 'chat.send':
        return this.chatSend(client, env);
      case 'auth':
        return this.send(client, errorFrame(env.id, 'BAD_REQUEST', '이미 인증되었습니다'));
      default:
        return this.send(client, errorFrame(env.id, 'BAD_REQUEST', '알 수 없는 메시지 종류입니다'));
    }
  }

  private async authenticate(client: Client, env: Envelope<{ token?: string }>) {
    if (env.type !== 'auth') {
      this.send(client, errorFrame(env.id, 'UNAUTHORIZED', '첫 메시지는 auth여야 합니다'));
      setTimeout(() => client.ws.close(1008, 'auth required'), 100);
      return;
    }
    const token = env.data?.token;
    if (!token) {
      client.authed = true;
      return this.send(client, encode('auth.ok', { ref: env.id, data: { guest: true } }));
    }
    try {
      client.user = await this.auth.verify(token);
      client.authed = true;
      this.send(client, encode('auth.ok', { ref: env.id, data: { guest: false, userId: client.user.id, name: client.user.name } }));
    } catch {
      this.send(client, errorFrame(env.id, 'UNAUTHORIZED', '채팅 토큰이 유효하지 않습니다'));
      setTimeout(() => client.ws.close(1008, 'invalid token'), 100);
    }
  }

  private async join(client: Client, env: Envelope) {
    const room = env.room ?? '';
    if (!ROOM_PATTERN.test(room)) return this.send(client, errorFrame(env.id, 'BAD_REQUEST', '잘못된 방 이름입니다'));
    if (!client.rooms.has(room)) {
      if (client.rooms.size >= MAX_ROOMS_PER_CONN) {
        return this.send(client, errorFrame(env.id, 'FORBIDDEN', '방은 최대 5개까지 입장할 수 있습니다'));
      }
      let r = this.rooms.get(room);
      if (!r) {
        r = {
          members: new Set(),
          pending: [],
          subs: [
            this.infra.nc.subscribe(`chat.room.${room}`, { callback: (_e, m) => this.onRoomMessage(room, m.data) }),
            this.infra.nc.subscribe(`chat.control.${room}`, { callback: (_e, m) => this.onControl(room, m.data) }),
          ],
        };
        this.rooms.set(room, r);
        metrics.rooms.inc();
      }
      r.members.add(client);
      client.rooms.add(room);
      await this.infra.waitSubscribed(room);
    }
    this.send(client, encode('room.joined', { room, ref: env.id }));
  }

  private leave(client: Client, room: string) {
    client.rooms.delete(room);
    const r = this.rooms.get(room);
    if (!r) return;
    r.members.delete(client);
    if (r.members.size === 0) {
      r.subs.forEach((s) => s.unsubscribe());
      this.rooms.delete(room);
      metrics.rooms.dec();
    }
  }

  private async chatSend(client: Client, env: Envelope<{ text?: string }>) {
    const room = env.room ?? '';
    if (!client.user) return this.send(client, errorFrame(env.id, 'UNAUTHORIZED', '로그인한 사용자만 채팅할 수 있습니다'));
    if (!client.rooms.has(room)) return this.send(client, errorFrame(env.id, 'NOT_JOINED', '먼저 방에 입장하세요'));
    const text = normalizeText(env.data?.text);
    if (!text) return this.send(client, errorFrame(env.id, 'BAD_REQUEST', '메시지는 1~300자여야 합니다'));

    const code = await this.infra.check(room, client.user.id);
    if (code === 'BANNED') return this.send(client, errorFrame(env.id, code, '채팅이 제한되었습니다'));
    if (code === 'RATE_LIMITED') return this.send(client, errorFrame(env.id, code, '메시지를 너무 빨리 보내고 있습니다'));
    if (code === 'SLOW_MODE') return this.send(client, errorFrame(env.id, code, '슬로우 모드: 잠시 후 다시 보내세요'));

    const msg: ChatMessage = {
      id: randomBytes(16).toString('hex'),
      room,
      userId: client.user.id,
      name: client.user.name,
      text,
      ts: Date.now(),
    };
    const data = jc.encode(msg);
    this.infra.nc.publish(`chat.room.${room}`, data);
    metrics.sent.inc();
    this.infra.js.publish('chat.persist', data, { msgID: msg.id }).catch((e) => this.log.warn(`chat.persist 발행 실패: ${e}`));
  }

  private onRoomMessage(room: string, data: Uint8Array) {
    try {
      this.rooms.get(room)?.pending.push(jc.decode(data) as ChatMessage);
    } catch {
      /* 잘못된 페이로드는 무시 */
    }
  }

  private onControl(room: string, data: Uint8Array) {
    let s: SystemData;
    try {
      s = jc.decode(data) as SystemData;
    } catch {
      return;
    }
    if (!s?.code) return;
    const frame = encode('chat.system', { room, data: s });
    this.rooms.get(room)?.members.forEach((c) => this.send(c, frame));
  }

  /** 방별로 쌓인 메시지를 chat.batch로 묶어 보낸다. 직렬화는 방마다 한 번. */
  private flush() {
    for (const [room, r] of this.rooms) {
      if (r.pending.length === 0) continue;
      const msgs = r.pending;
      r.pending = [];
      for (let i = 0; i < msgs.length; i += MAX_BATCH_SIZE) {
        const frame = encode('chat.batch', { room, data: { messages: msgs.slice(i, i + MAX_BATCH_SIZE) } });
        r.members.forEach((c) => this.send(c, frame));
        metrics.delivered.inc(r.members.size);
      }
    }
  }

  private send(client: Client, frame: string) {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    if (client.ws.bufferedAmount > MAX_BUFFERED) {
      client.ws.terminate();
      return;
    }
    client.ws.send(frame);
  }
}
