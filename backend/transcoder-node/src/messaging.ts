import { setTimeout as sleep } from 'node:timers/promises';
import type { Consumer, ConsumerConfig, NatsConnection } from 'nats';
import { log } from './log.js';

/** durable consumer를 만들거나 설정을 맞춘다. 스트림은 api가 만들므로 생길 때까지 기다린다 */
export async function ensureConsumer(nc: NatsConnection, stream: string, cfg: Partial<ConsumerConfig> & { durable_name: string }, signal: AbortSignal): Promise<Consumer> {
  for (;;) {
    signal.throwIfAborted();
    try {
      const jsm = await nc.jetstreamManager();
      const exists = await jsm.consumers.info(stream, cfg.durable_name).then(
        () => true,
        (e: { api_error?: { err_code?: number } }) => {
          if (e.api_error?.err_code === 10014) return false; // consumer not found
          throw e;
        },
      );
      if (exists) await jsm.consumers.update(stream, cfg.durable_name, cfg);
      else await jsm.consumers.add(stream, cfg);
      return await nc.jetstream().consumers.get(stream, cfg.durable_name);
    } catch (e) {
      log.warn(`${stream} 스트림 대기 중 (api가 만든다)`, { err: e });
      await sleep(3000, undefined, { signal });
    }
  }
}
