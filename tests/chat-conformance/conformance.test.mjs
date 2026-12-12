// 같은 시나리오를 chat-go 와 chat-nest 에 각각 실행하고, 마지막에 두 서버를 섞어서 확인한다.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, test } from 'node:test';
import Redis from 'ioredis';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { JSONCodec, connect } from 'nats';
import WebSocket from 'ws';

const TARGETS = {
  'chat-go': process.env.CHAT_GO_URL ?? 'ws://127.0.0.1:18082/ws',
  'chat-nest': process.env.CHAT_NEST_URL ?? 'ws://127.0.0.1:18083/ws',
};
const jc = JSONCodec();
let nc, redis, jwks, privateKey, n = 0;

const uniq = (p) => `${p}${Date.now().toString(36)}${n++}`;
const newRoom = () => `ch_${uniq('t')}`;

async function token(sub, { aud = 'mss-chat', exp = '5m', iss = 'mss-api' } = {}) {
  return new SignJWT({ name: `이름-${sub}` })
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .setSubject(sub).setIssuer(iss).setAudience(aud).setIssuedAt().setExpirationTime(exp)
    .sign(privateKey);
}

const clients = new Set();

class Client {
  constructor(url) {
    this.frames = [];
    this.waiters = [];
    this.seq = 0;
    this.ws = new WebSocket(url);
    clients.add(this.ws);
    this.ws.on('close', () => clients.delete(this.ws));
    this.closed = new Promise((r) => this.ws.on('close', (code) => r(code)));
    this.opened = new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.ws.on('message', (d) => {
      this.frames.push(JSON.parse(d.toString()));
      this.waiters.splice(0).forEach((w) => w());
    });
  }
  send(type, room, data) {
    const id = String(++this.seq);
    this.ws.send(JSON.stringify({ v: 1, type, id, room, data }));
    return id;
  }
  async wait(pred, ms = 4000) {
    const deadline = Date.now() + ms;
    for (;;) {
      const f = this.frames.find(pred);
      if (f) return f;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`시간 초과. 받은 프레임: ${JSON.stringify(this.frames)}`);
      await new Promise((r) => { const t = setTimeout(r, left); this.waiters.push(() => { clearTimeout(t); r(); }); });
    }
  }
  reply(id) { return this.wait((f) => f.ref === id); }
  waitText(text) { return this.wait((f) => f.type === 'chat.batch' && f.data.messages.some((m) => m.text === text)); }
  close() { this.ws.close(); }
}

async function join(url, room, userId) {
  const c = new Client(url);
  await c.opened;
  await c.reply(c.send('auth', undefined, userId ? { token: await token(userId) } : {}));
  if (room) assert.equal((await c.reply(c.send('room.join', room))).type, 'room.joined');
  return c;
}

async function waitHealthy(url) {
  const http = url.replace(/^ws/, 'http').replace(/\/ws$/, '/healthz');
  for (let i = 0; i < 60; i++) {
    if (await fetch(http).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${http} 준비 안 됨`);
}

before(async () => {
  const kp = await generateKeyPair('RS256');
  privateKey = kp.privateKey;
  const jwk = { ...(await exportJWK(kp.publicKey)), kid: 'test', alg: 'RS256', use: 'sig' };
  jwks = createServer((_q, r) => r.setHeader('content-type', 'application/json').end(JSON.stringify({ keys: [jwk] })));
  await new Promise((r) => jwks.listen(9099, '0.0.0.0', r));
  nc = await connect({ servers: process.env.NATS_URL ?? 'nats://127.0.0.1:14222' });
  redis = new Redis(process.env.VALKEY_URL ?? 'redis://127.0.0.1:16379');
  const jsm = await nc.jetstreamManager();
  await jsm.streams.add({ name: 'CHAT_PERSIST', subjects: ['chat.persist'] }).catch(() => {});
  await Promise.all(Object.values(TARGETS).map(waitHealthy));
});

after(async () => {
  clients.forEach((ws) => ws.terminate()); // 실패한 테스트가 남긴 연결
  await nc?.close();
  redis?.disconnect();
  jwks?.close();
});

for (const [name, url] of Object.entries(TARGETS)) {
  describe(name, () => {
    test('토큰 인증: 사용자 정보를 돌려준다', async () => {
      const c = new Client(url);
      await c.opened;
      const r = await c.reply(c.send('auth', undefined, { token: await token('u1') }));
      assert.equal(r.type, 'auth.ok');
      assert.deepEqual(r.data, { guest: false, userId: 'u1', name: '이름-u1' });
      c.close();
    });

    test('게스트: 읽기만 가능, 보내면 UNAUTHORIZED', async () => {
      const room = newRoom();
      const c = await join(url, room);
      const r = await c.reply(c.send('chat.send', room, { text: 'x' }));
      assert.equal(r.type, 'error');
      assert.equal(r.data.code, 'UNAUTHORIZED');
      c.close();
    });

    for (const [label, opts] of [['다른 용도(aud)', { aud: 'mss' }], ['만료', { exp: '-1m' }], ['다른 발급자', { iss: 'evil' }]]) {
      test(`잘못된 토큰 거부: ${label}`, async () => {
        const c = new Client(url);
        await c.opened;
        const r = await c.reply(c.send('auth', undefined, { token: await token('u1', opts) }));
        assert.equal(r.data.code, 'UNAUTHORIZED');
        assert.equal(await c.closed, 1008);
      });
    }

    test('첫 메시지가 auth가 아니면 거부하고 끊는다', async () => {
      const c = new Client(url);
      await c.opened;
      const r = await c.reply(c.send('room.join', newRoom()));
      assert.equal(r.data.code, 'UNAUTHORIZED');
      assert.equal(await c.closed, 1008);
    });

    test('메시지 전달과 chat.persist 기록', async () => {
      const room = newRoom();
      const sub = nc.subscribe('chat.persist', { max: 1 });
      const [a, b] = [await join(url, room, uniq('a')), await join(url, room)];
      a.send('chat.send', room, { text: '  안녕하세요  ' });
      const f = await b.waitText('안녕하세요');
      await a.waitText('안녕하세요');
      assert.equal(f.room, room);
      const m = f.data.messages[0];
      assert.deepEqual(Object.keys(m).sort(), ['id', 'name', 'room', 'text', 'ts', 'userId']);
      for await (const p of sub) assert.equal(jc.decode(p.data).id, m.id);
      a.close(); b.close();
    });

    test('방 밖에서는 NOT_JOINED, 나간 뒤에는 받지 않는다', async () => {
      const room = newRoom();
      const c = await join(url, undefined, uniq('a'));
      assert.equal((await c.reply(c.send('chat.send', room, { text: 'x' }))).data.code, 'NOT_JOINED');
      await c.reply(c.send('room.join', room));
      assert.equal((await c.reply(c.send('room.leave', room))).type, 'room.left');
      const other = await join(url, room, uniq('b'));
      other.send('chat.send', room, { text: '나간 뒤' });
      await other.waitText('나간 뒤');
      assert.ok(!c.frames.some((f) => f.type === 'chat.batch'));
      c.close(); other.close();
    });

    test('입력 검증: 방 이름, 길이, 알 수 없는 종류, 방 개수', async () => {
      const room = newRoom();
      const c = await join(url, room, uniq('a'));
      const code = async (...a) => (await c.reply(c.send(...a))).data?.code;
      assert.equal(await code('room.join', 'bad room'), 'BAD_REQUEST');
      assert.equal(await code('chat.send', room, { text: '   ' }), 'BAD_REQUEST');
      assert.equal(await code('chat.send', room, { text: '가'.repeat(301) }), 'BAD_REQUEST');
      assert.equal(await code('no.such'), 'BAD_REQUEST');
      for (let i = 0; i < 4; i++) assert.equal((await c.reply(c.send('room.join', newRoom()))).type, 'room.joined');
      assert.equal(await code('room.join', newRoom()), 'FORBIDDEN');
      assert.equal((await c.reply(c.send('ping'))).type, 'pong');
      c.ws.send('not json');
      await c.wait((f) => f.type === 'error' && !f.ref && f.data.code === 'BAD_REQUEST');
      c.close();
    });

    test('도배 방지: 3초에 5개까지', async () => {
      const room = newRoom();
      const c = await join(url, room, uniq('a'));
      for (let i = 0; i < 5; i++) c.send('chat.send', room, { text: `m${i}` });
      const r = await c.reply(c.send('chat.send', room, { text: 'm5' }));
      assert.equal(r.data.code, 'RATE_LIMITED');
      c.close();
    });

    test('천천히 보내면 6개 이상도 막히지 않는다', async () => {
      const room = newRoom();
      const c = await join(url, room, uniq('a'));
      for (let i = 0; i < 7; i++) {
        c.send('chat.send', room, { text: `s${i}` });
        await new Promise((r) => setTimeout(r, 800));
      }
      await c.waitText('s6');
      assert.ok(!c.frames.some((f) => f.type === 'error'));
      c.close();
    });

    test('밴과 슬로우 모드', async () => {
      const room = newRoom();
      const [banned, slow] = [uniq('a'), uniq('b')];
      await redis.set(`ban:chat:${room}:${banned}`, '1', 'EX', 60);
      const a = await join(url, room, banned);
      assert.equal((await a.reply(a.send('chat.send', room, { text: 'x' }))).data.code, 'BANNED');
      await redis.set(`slow:chat:${room}`, '30', 'EX', 60);
      const b = await join(url, room, slow);
      b.send('chat.send', room, { text: '첫번째' });
      await b.waitText('첫번째');
      assert.equal((await b.reply(b.send('chat.send', room, { text: '두번째' }))).data.code, 'SLOW_MODE');
      a.close(); b.close();
    });

    test('chat.control 은 chat.system 으로 전달된다', async () => {
      const room = newRoom();
      const c = await join(url, room);
      nc.publish(`chat.control.${room}`, jc.encode({ code: 'SLOW_MODE', seconds: 0 }));
      const f = await c.wait((x) => x.type === 'chat.system');
      assert.deepEqual(f.data, { code: 'SLOW_MODE', seconds: 0 });
      c.close();
    });

    test('room.joined 직후에 온 메시지를 놓치지 않는다', async () => {
      for (let round = 0; round < 20; round++) {
        await Promise.all(Array.from({ length: 30 }, async () => {
          const room = newRoom();
          const c = await join(url, room);
          nc.publish(`chat.control.${room}`, jc.encode({ code: 'SLOW_MODE', seconds: 0 }));
          await c.wait((x) => x.type === 'chat.system');
          c.close();
        }));
      }
    });
  });
}

test('chat-go 와 chat-nest 를 섞어도 같은 방에서 대화한다', async () => {
  const room = newRoom();
  const go = await join(TARGETS['chat-go'], room, uniq('g'));
  const nest = await join(TARGETS['chat-nest'], room, uniq('n'));
  go.send('chat.send', room, { text: 'go에서' });
  await nest.waitText('go에서');
  nest.send('chat.send', room, { text: 'nest에서' });
  await go.waitText('nest에서');
  go.close(); nest.close();
});
