/** transcode.request를 받아 HLS 사다리를 만들고 스토리지에 올린다 */
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { AckPolicy, nanos, type Consumer, type JsMsg, type NatsConnection } from 'nats';
import { config } from './config.js';
import { hlsArgs, probeFile, runFfmpeg, selectLadder, thumbnail, VOD_LADDER } from './ffmpeg.js';
import { log } from './log.js';
import { ensureConsumer } from './messaging.js';
import type { Store } from './store.js';

const ACK_WAIT_MS = 2 * 60_000;
const MAX_DELIVER = 3;

interface Request {
  eventId: string;
  videoId: string;
  sourceKey: string;
}

/** transcode.done 페이로드 (contracts/nats-subjects.md) */
interface Done {
  videoId: string;
  status: 'READY' | 'FAILED';
  durationSec?: number;
  renditions?: { name: string; height: number; videoKbps: number; audioKbps: number }[];
  error?: string;
}

export class VodWorker {
  constructor(
    private readonly nc: NatsConnection,
    private readonly store: Store,
  ) {}

  /** 스트림이 준비될 때까지 기다린 뒤 CONCURRENCY 개의 작업을 동시에 처리한다 */
  async run(signal: AbortSignal): Promise<void> {
    const consumer = await ensureConsumer(
      this.nc,
      'TRANSCODE',
      {
        durable_name: 'transcoder-vod',
        filter_subject: 'transcode.request',
        ack_policy: AckPolicy.Explicit,
        ack_wait: nanos(ACK_WAIT_MS),
        max_deliver: MAX_DELIVER,
        max_ack_pending: config.concurrency,
      },
      signal,
    );
    log.info('VOD 트랜스코더 시작', { impl: 'node', concurrency: config.concurrency, hwaccel: config.hwaccel });
    await Promise.all(Array.from({ length: config.concurrency }, () => this.loop(consumer, signal)));
  }

  private async loop(consumer: Consumer, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        const msg = await consumer.next({ expires: 5000 });
        if (msg) await this.handle(msg, signal);
      } catch (e) {
        if (signal.aborted) return;
        log.warn('작업 가져오기 실패', { err: e });
        await sleep(1000);
      }
    }
  }

  private async handle(msg: JsMsg, signal: AbortSignal): Promise<void> {
    const req = parseRequest(msg);
    if (!req) {
      log.error('잘못된 요청 폐기', { data: msg.string() });
      msg.term();
      return;
    }

    let result: Done;
    const heartbeat = setInterval(() => msg.working(), ACK_WAIT_MS / 3); // 긴 작업 동안 재전달되지 않게
    try {
      result = await this.transcode(req, signal);
    } catch (e) {
      const attempt = msg.info.deliveryCount;
      const final = attempt >= MAX_DELIVER;
      log.error('변환 실패', { videoId: req.videoId, err: e, attempt, final });
      if (signal.aborted) return msg.nak(); // 종료 중: 다른 인스턴스가 다시 처리
      if (!final) return msg.nak(30_000);
      result = { videoId: req.videoId, status: 'FAILED', error: (e as Error).message.slice(0, 900) };
    } finally {
      clearInterval(heartbeat);
    }

    try {
      // 같은 요청의 결과는 한 번만 (중복 제거 창 안에서)
      await this.nc.jetstream().publish('transcode.done', JSON.stringify(result), { msgID: `done-${req.videoId}-${req.eventId}`, timeout: 10_000 });
    } catch (e) {
      log.error('transcode.done 발행 실패 → 재시도', { videoId: req.videoId, err: e });
      return msg.nak(10_000);
    }
    msg.ack();
    log.info('변환 끝', { videoId: req.videoId, status: result.status });
  }

  private async transcode({ videoId, sourceKey }: Request, signal: AbortSignal): Promise<Done> {
    const work = join(config.workDir, videoId);
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true });
    try {
      const src = await this.store.fetch(sourceKey, work, signal).catch((e: Error) => {
        throw new Error(`원본 읽기 실패: ${e.message}`);
      });
      try {
        const probe = await probeFile(src.path, signal);
        const ladder = selectLadder(VOD_LADDER, probe.height);
        log.info('변환 시작', { videoId, duration: probe.durationSec, height: probe.height, renditions: ladder.length });

        const out = join(work, 'out');
        for (const r of ladder) await mkdir(join(out, r.name), { recursive: true });
        let last = -1;
        await runFfmpeg(
          hlsArgs({ input: src.path, outDir: out, ladder, hasAudio: probe.hasAudio, segmentSec: 4, hwaccel: config.hwaccel, preset: config.preset }),
          (sec) => {
            if (probe.durationSec <= 0) return;
            const pct = Math.floor(Math.min(95, (sec / probe.durationSec) * 95)); // 업로드 몫으로 5% 남김
            if (pct >= last + 5) this.progress(videoId, (last = pct));
          },
          signal,
        );

        await mkdir(join(out, 'thumbs'), { recursive: true });
        await thumbnail(src.path, join(out, 'thumbs', 'poster.jpg'), probe.durationSec, signal).catch((e: Error) => {
          if (signal.aborted) throw e;
          log.warn('썸네일 실패 (계속 진행)', { videoId, err: e });
        });

        const prefix = `vod/${videoId}/`;
        await this.store.deletePrefix(prefix); // 재시도 시 이전 결과 제거
        await this.store.putDir(out, prefix, signal).catch((e: Error) => {
          throw new Error(`결과 업로드 실패: ${e.message}`);
        });
        this.progress(videoId, 100);
        return {
          videoId,
          status: 'READY',
          durationSec: Math.round(probe.durationSec),
          renditions: ladder.map(({ name, height, videoKbps, audioKbps }) => ({ name, height, videoKbps, audioKbps })),
        };
      } finally {
        await src.cleanup();
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  private progress(videoId: string, percent: number): void {
    this.nc.publish('transcode.progress', JSON.stringify({ videoId, percent }));
  }
}

function parseRequest(msg: JsMsg): Request | null {
  try {
    const req = msg.json<Request>();
    return req?.videoId && req.sourceKey ? req : null;
  } catch {
    return null;
  }
}
