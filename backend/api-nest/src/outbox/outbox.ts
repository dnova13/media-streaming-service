import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { repeat } from '../common/repeat';
import { Valkey } from '../common/valkey';
import { Db, type Sql } from '../db/db.service';
import { isJetStream, Messaging } from '../messaging/messaging';

/**
 * 트랜잭셔널 아웃박스에 이벤트를 저장한다. 업무 데이터와 **같은 트랜잭션**(tx)을 넘겨야 한다.
 * 페이로드에는 eventId가 자동으로 들어가고, JetStream 발행 시 Nats-Msg-Id로도 쓰인다.
 */
export async function publishLater(tx: Sql, subject: string, payload: Record<string, unknown>): Promise<void> {
  const eventId = randomUUID();
  await tx.run('INSERT INTO outbox_events (id, subject, payload) VALUES ($1, $2, $3)', [eventId, subject, JSON.stringify({ ...payload, eventId })]);
}

/** 저장된 이벤트를 0.5초마다 NATS로 보낸다 */
@Injectable()
export class OutboxRelay implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(OutboxRelay.name);
  private stop?: () => Promise<void>;

  constructor(
    private readonly db: Db,
    private readonly valkey: Valkey,
    private readonly messaging: Messaging,
  ) {}

  onApplicationBootstrap() {
    this.stop = repeat('아웃박스 릴레이', 500, () => this.valkey.withLock('outbox-relay', 30, () => this.relay()));
  }

  onModuleDestroy() {
    return this.stop?.();
  }

  private async relay(): Promise<void> {
    const events = await this.db.query<{ id: string; subject: string; payload: string; attempts: number }>(
      'SELECT id, subject, payload, attempts FROM outbox_events WHERE sent_at IS NULL ORDER BY created_at LIMIT 100',
    );
    for (const e of events) {
      try {
        if (isJetStream(e.subject)) await this.messaging.js.publish(e.subject, e.payload, { msgID: e.id });
        else this.messaging.nc.publish(e.subject, e.payload);
      } catch (err) {
        this.log.warn(`아웃박스 발행 실패 ${e.subject} (${e.attempts + 1}회): ${(err as Error).message}`);
        await this.db.run('UPDATE outbox_events SET attempts = attempts + 1 WHERE id = $1', [e.id]);
        return; // 순서 유지를 위해 실패하면 다음 주기에 재시도
      }
      await this.db.run('UPDATE outbox_events SET sent_at = now() WHERE id = $1', [e.id]);
    }
  }

  @Cron('0 0 4 * * *')
  async cleanup(): Promise<void> {
    const deleted = await this.db.run("DELETE FROM outbox_events WHERE sent_at < now() - interval '7 days'");
    if (deleted) this.log.log(`발행 완료 아웃박스 ${deleted}건 정리`);
  }
}
