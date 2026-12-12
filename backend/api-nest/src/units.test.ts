import assert from 'node:assert/strict';
import { test } from 'node:test';
import { omitNulls } from './common/json.interceptor';
import { seoulDate } from './common/time';
import { flywayChecksum } from './db/migrator';
import { isInternalIp, streamKeyOf } from './live/live.service';
import { isJetStream } from './messaging/messaging';

test('아웃박스 subject 라우팅', () => {
  for (const s of ['transcode.request', 'live.started', 'search.index']) assert.ok(isJetStream(s), s);
  for (const s of ['chat.control.ch_1', 'transcode.progress']) assert.ok(!isJetStream(s), s);
});

test('Flyway 체크섬은 줄바꿈 방식과 무관하다', () => {
  assert.equal(flywayChecksum('a\r\nb\r\n'), flywayChecksum('a\nb\n'));
  assert.equal(flywayChecksum('123456789'), 0xcbf43926 | 0); // CRC32 표준 검사값
});

test('null 항목은 응답에서 뺀다', () => {
  assert.deepEqual(omitNulls({ a: null, b: 0, c: '', d: [{ e: undefined, f: false }] }), { b: 0, c: '', d: [{ f: false }] });
});

test('인제스트 경로와 내부 IP', () => {
  assert.equal(streamKeyOf('live/key-1'), 'key-1');
  assert.equal(streamKeyOf('/live/key-1'), 'key-1');
  for (const p of ['live/', 'other/key', undefined]) assert.equal(streamKeyOf(p), null);
  for (const ip of ['127.0.0.1', '172.18.0.5', '::1', '::ffff:10.0.0.1']) assert.ok(isInternalIp(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '', 'host', undefined]) assert.ok(!isInternalIp(ip), String(ip));
});

test('날짜는 한국 시간 기준', () => {
  assert.equal(seoulDate(new Date('2026-12-12T15:30:00Z')), '2026-12-13');
});
