import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';
import { connect, JetStreamClient, NatsConnection } from 'nats';
import { config } from './config';
import { ErrorCode } from './protocol';

const SUBSCRIBE_TIMEOUT_MS = 2_000;

/** NATS 연결과 Valkey 기반 제한(밴, 도배, 슬로우 모드). 키는 contracts/valkey-keys.md */
@Injectable()
export class InfraService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(InfraService.name);
  nc!: NatsConnection;
  js!: JetStreamClient;
  readonly redis = new Redis({
    host: config.valkeyHost,
    port: config.valkeyPort,
    password: config.valkeyPassword,
    lazyConnect: false,
    maxRetriesPerRequest: 2,
  });

  async onModuleInit() {
    this.nc = await connect({
      servers: config.natsUrl,
      user: config.natsUser,
      pass: config.natsPassword,
      name: config.instanceId,
      maxReconnectAttempts: -1,
      waitOnFirstConnect: true,
    });
    this.js = this.nc.jetstream();
    this.log.log(`NATS 연결: ${config.natsUrl}`);
  }

  async onModuleDestroy() {
    await this.nc?.drain();
    this.redis.disconnect();
  }

  /**
   * NATS 서버가 앞서 보낸 구독을 처리할 때까지 기다린다.
   * 이 확인 없이 room.joined를 보내면 입장 직후의 메시지를 놓칠 수 있다.
   * NATS가 끊긴 동안에도 입장은 허용한다 (재연결되면 구독이 복구된다).
   */
  async waitSubscribed(room: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('시간 초과')), SUBSCRIBE_TIMEOUT_MS);
    });
    try {
      await Promise.race([this.nc.flush(), timeout]);
    } catch (e) {
      this.log.warn(`NATS 구독 확인 실패 room=${room}: ${e}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** 보내도 되면 null, 아니면 에러 코드 */
  async check(room: string, userId: string): Promise<ErrorCode | null> {
    if (await this.redis.exists(`ban:chat:${room}:${userId}`)) return 'BANNED';

    const rlKey = `rl:chat:${userId}:${room}`;
    const res = await this.redis.multi().incr(rlKey).expire(rlKey, 3, 'NX').exec();
    const count = Number(res?.[0]?.[1] ?? 0);
    if (count > 5) return 'RATE_LIMITED';

    const slow = Number((await this.redis.get(`slow:chat:${room}`)) ?? 0);
    if (slow > 0) {
      const ok = await this.redis.set(`slowrl:chat:${room}:${userId}`, '1', 'EX', slow, 'NX');
      if (ok !== 'OK') return 'SLOW_MODE';
    }
    return null;
  }
}
