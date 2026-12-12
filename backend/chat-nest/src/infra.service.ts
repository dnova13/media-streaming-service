import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';
import { connect, JetStreamClient, NatsConnection } from 'nats';
import { config } from './config';
import { ErrorCode } from './protocol';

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
