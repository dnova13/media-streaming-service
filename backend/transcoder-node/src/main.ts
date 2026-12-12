/** Node.js + FFmpeg 트랜스코더. MODE=vod (업로드 영상 변환) | MODE=live (방송 실시간 변환) */
import { createServer } from 'node:http';
import { connect, Events } from 'nats';
import { config } from './config.js';
import { LiveManager } from './live.js';
import { log } from './log.js';
import { createStore } from './store.js';
import { VodWorker } from './vod.js';

const stop = new AbortController();
process.once('SIGTERM', () => stop.abort());
process.once('SIGINT', () => stop.abort());

async function main(): Promise<void> {
  const store = createStore(config);
  const nc = await connect({
    servers: config.natsUrl,
    user: config.natsUser,
    pass: config.natsPassword,
    name: `transcoder-node-${config.mode}`,
    maxReconnectAttempts: -1,
    waitOnFirstConnect: true,
  });

  let connected = true;
  void (async () => {
    for await (const s of nc.status()) {
      if (s.type === Events.Disconnect) connected = false;
      if (s.type === Events.Reconnect) connected = true;
    }
  })();
  // 상태 확인용 HTTP (작업은 HTTP가 아니라 NATS로 받는다)
  createServer((req, res) => {
    if (req.url !== '/healthz') return res.writeHead(404).end();
    res.writeHead(connected ? 200 : 503).end(connected ? 'ok' : 'nats disconnected');
  }).listen(8090);

  try {
    if (config.mode === 'vod') await new VodWorker(nc, store).run(stop.signal);
    else if (config.mode === 'live') await new LiveManager(nc, store).run(stop.signal);
    else throw new Error('MODE는 vod 또는 live');
  } finally {
    await nc.drain();
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    if (stop.signal.aborted) process.exit(0);
    log.error('실행 오류', { err: e });
    process.exit(1);
  },
);
