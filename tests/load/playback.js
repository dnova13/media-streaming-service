// HLS 시청자 흉내: 마스터 → 화질 선택 → 세그먼트를 재생 속도에 맞춰 받는다.
// k6 run -e BASE=http://localhost:8088 -e VUS=50 playback.js   (PACE=0 이면 쉬지 않고 최대 처리량 측정)
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const BASE = __ENV.BASE || 'http://localhost:8088';
const VIDEOS = (__ENV.VIDEOS || 'bench1,bench2').split(',');
const PACE = (__ENV.PACE || '1') === '1';
const segment = new Trend('segment_ms', true);
const late = new Rate('segment_late'); // 4초 세그먼트를 4초 안에 못 받은 비율 = 버퍼링 위험
const hit = new Rate('cache_hit');

export const options = {
  vus: Number(__ENV.VUS || 50),
  duration: __ENV.DURATION || '2m',
  summaryTrendStats: ['avg', 'p(50)', 'p(95)', 'p(99)', 'max'],
  thresholds: { http_req_failed: ['rate<0.01'], segment_late: ['rate<0.01'] },
};

export default function () {
  const base = `${BASE}/vod/${VIDEOS[Math.floor(Math.random() * VIDEOS.length)]}`;
  check(http.get(`${base}/master.m3u8`), { master: (r) => r.status === 200 });
  const q = ['1080p', '720p', '720p', '480p'][Math.floor(Math.random() * 4)];
  const segs = http.get(`${base}/${q}/index.m3u8`).body.split('\n').filter((l) => l.endsWith('.m4s'));
  let i = Math.floor(Math.random() * segs.length); // 시청 위치를 흩뜨린다
  for (let n = 0; n < 15 && i < segs.length; n++, i++) {
    const r = http.get(`${base}/${q}/${segs[i]}`, { responseType: 'none', tags: { name: 'segment' } });
    segment.add(r.timings.duration);
    late.add(r.timings.duration > 4000);
    if (r.headers['X-Cache']) hit.add(r.headers['X-Cache'] === 'HIT');
    if (PACE) sleep(Math.max(0, 4 - r.timings.duration / 1000));
  }
}
