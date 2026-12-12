import { BeforeApplicationShutdown, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  connect,
  consumerOpts,
  createInbox,
  nanos,
  RetentionPolicy,
  StorageType,
  type JetStreamClient,
  type NatsConnection,
  type StreamConfig,
} from 'nats';
import { config } from '../config';

const DAY_MS = 24 * 60 * 60 * 1000;

/** contracts/nats-subjects.md 의 JetStream 스트림. api가 시작할 때 만든다 */
const STREAMS: (Partial<StreamConfig> & { name: string; subjects: string[] })[] = [
  {
    name: 'TRANSCODE',
    subjects: ['transcode.request', 'transcode.done'],
    retention: RetentionPolicy.Workqueue,
    storage: StorageType.File,
    duplicate_window: nanos(120_000),
  },
  { name: 'CHAT_PERSIST', subjects: ['chat.persist'], retention: RetentionPolicy.Workqueue, storage: StorageType.File, max_bytes: 1024 ** 3 },
  {
    name: 'EVENTS',
    subjects: ['live.>', 'search.index'],
    retention: RetentionPolicy.Limits,
    storage: StorageType.File,
    max_age: nanos(7 * DAY_MS),
    duplicate_window: nanos(120_000),
  },
];

const JETSTREAM_SUBJECTS = new Set(['transcode.request', 'transcode.done', 'chat.persist', 'search.index']);

/** 아웃박스 릴레이가 JetStream으로 보낼지(true), Core로 보낼지(false) */
export const isJetStream = (subject: string) => JETSTREAM_SUBJECTS.has(subject) || subject.startsWith('live.');

type Handler = (payload: unknown) => Promise<void>;

/** NATS 연결, 스트림 준비, 구독 */
@Injectable()
export class Messaging implements OnModuleInit, BeforeApplicationShutdown {
  private readonly log = new Logger(Messaging.name);
  nc!: NatsConnection;
  js!: JetStreamClient;

  async onModuleInit() {
    this.nc = await connect({
      servers: config.nats.url,
      user: config.nats.user,
      pass: config.nats.password,
      name: 'mss-api-nest',
      maxReconnectAttempts: -1,
      waitOnFirstConnect: true,
    });
    this.js = this.nc.jetstream();
    const jsm = await this.nc.jetstreamManager();
    const existing = new Set((await jsm.streams.list().next()).map((s) => s.config.name));
    for (const { name, ...cfg } of STREAMS) {
      if (existing.has(name)) await jsm.streams.update(name, cfg);
      else await jsm.streams.add({ name, ...cfg });
      this.log.log(`JetStream 스트림 준비: ${name} ${cfg.subjects}`);
    }
  }

  async beforeApplicationShutdown() {
    await this.nc.drain(); // 처리 중인 메시지를 끝내고 연결을 닫는다
  }

  /** Core NATS 구독 (저장 없음, 놓쳐도 되는 메시지) */
  subscribe(subject: string, handler: Handler): void {
    const sub = this.nc.subscribe(subject);
    void (async () => {
      for await (const msg of sub) {
        await Promise.resolve()
          .then(() => handler(msg.json()))
          .catch((e) => this.log.warn(`Core 메시지 처리 실패 ${subject}: ${e.message}`));
      }
    })();
    this.log.log(`Core 구독: ${subject}`);
  }

  /**
   * JetStream durable 구독. 예외가 나면 5초 뒤 다시 받는다.
   * Spring 버전이 만든 consumer를 그대로 이어 쓰도록 이름, 방식(push), 설정을 똑같이 맞춘다.
   */
  async consume(stream: string, durable: string, subject: string, handler: Handler): Promise<void> {
    const opts = consumerOpts();
    opts.bindStream(stream);
    opts.durable(durable);
    opts.deliverTo(createInbox());
    opts.deliverAll();
    opts.manualAck();
    opts.ackExplicit();
    opts.ackWait(60_000);
    opts.maxDeliver(10);
    const sub = await this.js.subscribe(subject, opts);
    void (async () => {
      for await (const msg of sub) {
        try {
          await handler(msg.json());
          msg.ack();
        } catch (e) {
          this.log.warn(`JetStream 처리 실패 ${durable} (재시도 예정): ${(e as Error).message}`);
          msg.nak(5000);
        }
      }
    })();
    this.log.log(`JetStream 구독: ${subject} (${durable})`);
  }
}
