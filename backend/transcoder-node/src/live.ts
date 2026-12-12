/**
 * live.started / live.ended를 받아 방송별 FFmpeg를 관리한다.
 *
 * 입력: rtmp://ingest:1935/{streamPath} (MediaMTX)
 * 출력: {LIVE_DIR}/{channelId}/master.m3u8 (1초 세그먼트, 로컬 디스크 → Nginx 직접 서빙)
 * 녹화: 원본을 fMP4로 복사 저장 → 방송 종료 후 live-archive/{sessionId}.mp4로 올리고 live.archived 발행
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { AckPolicy, DeliverPolicy, nanos, type JsMsg, type NatsConnection } from 'nats';
import { config } from './config.js';
import { hlsArgs, LIVE_LADDER } from './ffmpeg.js';
import { log } from './log.js';
import { ensureConsumer } from './messaging.js';
import type { Store } from './store.js';

const STOP_TIMEOUT_MS = 15_000;
const KEEP_AFTER_MS = 30_000; // 종료 후 플레이어가 마지막 세그먼트를 받을 시간

interface LiveEvent {
  channelId: string;
  sessionId: string;
  streamPath?: string;
}

interface Session {
  ev: LiveEvent;
  child: ChildProcess;
  archive: string;
  /** FFmpeg가 끝나면 완료 */
  exited: Promise<void>;
  /** 녹화본 등록까지 끝나면 완료 */
  archived: Promise<void>;
}

export class LiveManager {
  private readonly sessions = new Map<string, Session>(); // channelId → 진행 중 방송

  constructor(
    private readonly nc: NatsConnection,
    private readonly store: Store,
  ) {}

  async run(signal: AbortSignal): Promise<void> {
    const consumer = await ensureConsumer(
      this.nc,
      'EVENTS',
      {
        durable_name: 'transcoder-live',
        filter_subjects: ['live.started', 'live.ended'],
        ack_policy: AckPolicy.Explicit,
        ack_wait: nanos(30_000),
        max_deliver: 5,
        deliver_policy: DeliverPolicy.New,
      },
      signal,
    );
    const messages = await consumer.consume();
    signal.addEventListener('abort', () => messages.stop(), { once: true });
    log.info('라이브 트랜스코더 시작', { impl: 'node', ingest: config.ingestUrl, liveDir: config.liveDir });

    for await (const msg of messages) await this.handle(msg);
    if (!signal.aborted) throw new Error('NATS 구독이 끝났습니다');

    const active = [...this.sessions.values()];
    await Promise.all(active.map((s) => this.stop(s)));
    await Promise.all(active.map((s) => s.archived));
  }

  private async handle(msg: JsMsg): Promise<void> {
    let ev: LiveEvent;
    try {
      ev = msg.json<LiveEvent>();
      if (!isId(ev.channelId) || !isId(ev.sessionId)) throw new Error('ID 없음');
    } catch {
      return msg.term();
    }
    if (msg.subject === 'live.started') {
      try {
        await this.start(ev);
      } catch (e) {
        log.error('라이브 변환 시작 실패', { channel: ev.channelId, err: e });
        return msg.nak(2000);
      }
    } else {
      const s = this.sessions.get(ev.channelId);
      if (s) void this.stop(s);
    }
    msg.ack();
  }

  private async start(ev: LiveEvent): Promise<void> {
    const previous = this.sessions.get(ev.channelId);
    if (previous?.ev.sessionId === ev.sessionId) return; // 중복 수신
    if (previous) await this.stop(previous);

    const outDir = join(config.liveDir, ev.channelId);
    await rm(outDir, { recursive: true, force: true });
    for (const r of LIVE_LADDER) await mkdir(join(outDir, r.name), { recursive: true });
    const archiveDir = join(config.workDir, 'live-archive');
    await mkdir(archiveDir, { recursive: true });
    const archive = join(archiveDir, `${ev.sessionId}.mp4`);

    const args = hlsArgs({
      input: `${config.ingestUrl}/${ev.streamPath}`,
      inputArgs: ['-rw_timeout', '15000000'],
      outDir,
      ladder: LIVE_LADDER,
      hasAudio: true,
      segmentSec: 1,
      live: true,
      hwaccel: config.hwaccel,
      preset: 'veryfast',
      // 녹화: 재인코딩 없이 원본 복사. 비정상 종료에도 읽을 수 있게 fragmented MP4
      extraOutput: ['-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', archive],
    });
    // 라이브는 실시간 인코딩이 우선: 지연을 줄이는 튜닝
    const child = spawn('ffmpeg', ['-fflags', 'nobuffer', ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
    await new Promise<void>((resolve, reject) => child.once('spawn', resolve).once('error', reject));

    const exited = new Promise<void>((resolve) => {
      child.once('close', (code, sig) => {
        if (code !== 0) log.info('라이브 FFmpeg 종료', { channel: ev.channelId, code, signal: sig });
        if (this.sessions.get(ev.channelId) === session) this.sessions.delete(ev.channelId);
        resolve();
      });
    });
    const session: Session = { ev, child, archive, exited, archived: exited.then(() => this.archive(ev, archive)) };
    this.sessions.set(ev.channelId, session);
    void exited.then(() => this.removeOutputLater(ev.channelId, outDir));
    log.info('라이브 변환 시작', { channel: ev.channelId, session: ev.sessionId });
  }

  /** FFmpeg에 SIGINT를 보내 정상 종료(녹화 파일 마무리)를 유도한다 */
  private async stop(s: Session): Promise<void> {
    s.child.kill('SIGINT');
    const kill = setTimeout(() => s.child.kill('SIGKILL'), STOP_TIMEOUT_MS);
    await s.exited;
    clearTimeout(kill);
  }

  /** 녹화본을 올리고 live.archived를 발행한다. 실패해도 예외를 던지지 않는다 */
  private async archive({ channelId, sessionId }: LiveEvent, path: string): Promise<void> {
    try {
      const size = await stat(path).then((s) => s.size, () => 0);
      if (size < 1024) return log.warn('녹화본 없음', { session: sessionId });
      const sourceKey = `live-archive/${sessionId}.mp4`;
      await retry(5, () => this.store.putFile(path, sourceKey));
      await retry(5, () =>
        this.nc.jetstream().publish('live.archived', JSON.stringify({ channelId, sessionId, sourceKey }), { msgID: `archived-${sessionId}`, timeout: 10_000 }),
      );
      log.info('녹화본 등록 요청', { session: sessionId, key: sourceKey });
    } catch (e) {
      log.error('녹화본 등록 실패', { session: sessionId, err: e });
    } finally {
      await rm(path, { force: true }).catch(() => {});
    }
  }

  /** 잠시 뒤 HLS 출력을 지운다. 그사이 같은 채널이 다시 방송을 시작했으면 새 방송의 폴더이므로 두고 나온다 */
  private async removeOutputLater(channelId: string, outDir: string): Promise<void> {
    await sleep(KEEP_AFTER_MS, undefined, { ref: false });
    if (!this.sessions.has(channelId)) await rm(outDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** 폴더 이름으로 쓰므로 안전한 문자만 허용한다 */
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]+$/.test(v);

async function retry(times: number, fn: () => Promise<unknown>): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await fn();
      return;
    } catch (e) {
      if (i >= times) throw e;
      await sleep(i * 2000);
    }
  }
}
