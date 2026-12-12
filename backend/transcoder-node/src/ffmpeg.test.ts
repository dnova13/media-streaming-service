import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { hlsArgs, parseProgress, selectLadder, VOD_LADDER } from './ffmpeg.js';

test('원본보다 큰 화질은 만들지 않고, 최소 한 단계는 남긴다', () => {
  assert.deepEqual(selectLadder(VOD_LADDER, 720).map((r) => r.name), ['720p', '480p']);
  assert.deepEqual(selectLadder(VOD_LADDER, 360).map((r) => r.name), ['480p']);
});

test('HLS 명령 인자', () => {
  const base = { input: 'in.mp4', outDir: '/out', ladder: VOD_LADDER.slice(1), hasAudio: true, segmentSec: 4, preset: 'veryfast' };
  const args = hlsArgs({ ...base, hwaccel: 'none' }).join(' ');
  for (const want of ['split=2[s0][s1]', 'v:0,a:0,name:720p v:1,a:1,name:480p', '-hls_playlist_type vod', '-hls_segment_type fmp4', '/out/%v/index.m3u8']) {
    assert.ok(args.includes(want), `인자에 ${want} 없음: ${args}`);
  }
  assert.ok(hlsArgs({ ...base, hwaccel: 'nvenc' }).join(' ').includes('-c:v:1 h264_nvenc -preset:v:1 p4 -rc:v:1 vbr'));
});

test('진행 시간 읽기', async () => {
  let last = 0;
  await parseProgress(Readable.from(['frame=10\nout_time_us=2500000\nprogress=continue\n']), (s) => (last = s));
  assert.equal(last, 2.5);
});
