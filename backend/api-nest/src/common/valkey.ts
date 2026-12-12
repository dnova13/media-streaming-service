import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { config } from '../config';

const RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

/** Valkey 연결. 키 이름은 contracts/valkey-keys.md */
@Injectable()
export class Valkey extends Redis implements OnApplicationShutdown {
  constructor() {
    super({ ...config.valkey, maxRetriesPerRequest: 2 });
    this.on('error', (e) => new Logger('valkey').warn(e.message));
  }

  onApplicationShutdown() {
    this.disconnect();
  }

  /** 예약 작업이 동시에 두 번 돌지 않게 하는 락. 이미 누가 잡고 있으면 그냥 넘어간다 */
  async withLock(name: string, ttlSec: number, block: () => Promise<void>): Promise<void> {
    const key = `lock:${name}`;
    const token = randomUUID();
    if ((await this.set(key, token, 'EX', ttlSec, 'NX')) !== 'OK') return;
    try {
      await block();
    } finally {
      await this.eval(RELEASE, 1, key, token);
    }
  }
}
