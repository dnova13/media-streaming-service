// 실행 중인 스택(BASE_URL)에 실제 요청을 보내 검사한다. 어느 구현이 떠 있는지는 모른다.
// STATE_FILE에 계정과 영상을 남겨서, 구현을 바꾼 다음 실행에서 이전 데이터가 그대로 쓰이는지도 본다.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8088';
const STATE = process.env.STATE_FILE;
const run = promisify(execFile);
const tag = Date.now().toString(36);

/** 쿠키를 기억하는 사용자 */
class User {
  cookie = '';
  async req(method, path, body, headers = {}) {
    const res = await fetch(BASE + path, {
      method,
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie().find((c) => c.startsWith('mss_at='));
    if (set) this.cookie = set.split(';')[0];
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, setCookie: set };
  }
  async ok(method, path, body) {
    const r = await this.req(method, path, body);
    assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }
}

const guest = new User();
const owner = new User();
const viewer = new User();
const account = (name) => ({ email: `${name}-${tag}@example.com`, password: `pw-${name}-${tag}`, displayName: `${name} 사용자`, handle: `${name}_${tag}` });
const ownerAccount = account('owner');

async function until(what, fn, timeoutSec = 60) {
  const end = Date.now() + timeoutSec * 1000;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(500);
  }
  assert.fail(`시간 초과: ${what}`);
}

const compose = (...args) => run('docker', ['compose', ...args], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });

/** 트랜스코더 컨테이너의 ffmpeg로 시험 영상을 만든다 */
async function sampleVideo() {
  const { stdout } = await compose(
    'exec', '-T', 'transcoder', 'ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-f', 'lavfi', '-i', 'sine=440',
    '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1',
  );
  return stdout;
}

const b64 = (s) => Buffer.from(s).toString('base64');
const tus = (token, extra = {}) => ({ 'Tus-Resumable': '1.0.0', Authorization: `Bearer ${token}`, ...extra });

const createUpload = (token, videoId, size, type = 'video/mp4') =>
  fetch(`${BASE}/upload/`, {
    method: 'POST',
    headers: tus(token, { 'Upload-Length': String(size), 'Upload-Metadata': `videoId ${b64(videoId)},filetype ${b64(type)},filename ${b64('시험.mp4')}` }),
  });

const patchUpload = (token, url, data, offset) =>
  fetch(url, { method: 'PATCH', headers: tus(token, { 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' }), body: data });

const studioVideo = async (id) => (await owner.ok('GET', '/api/studio/videos')).find((v) => v.id === id);

let sample;
let previous;
const ctx = {};

before(async () => {
  sample = await sampleVideo();
  previous = STATE && existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : null;
  await owner.ok('POST', '/api/auth/signup', ownerAccount);
  await viewer.ok('POST', '/api/auth/signup', account('viewer'));
  ctx.channel = (await owner.ok('GET', '/api/me')).channel;
});

after(() => {
  if (STATE && ctx.videoId) writeFileSync(STATE, JSON.stringify({ account: ownerAccount, cookie: owner.cookie, videoId: ctx.videoId, handle: ownerAccount.handle }));
});

describe('구현을 바꾼 뒤에도 이전 데이터가 그대로다', () => {
  test('로그인 유지, 비밀번호 로그인, 영상 재생, 검색', async (t) => {
    if (!previous) return t.skip('이전 실행 없음');
    const old = new User();
    old.cookie = previous.cookie;
    assert.equal((await old.ok('GET', '/api/me')).channel.handle, previous.handle, '이전 서버가 발급한 토큰');
    await new User().ok('POST', '/api/auth/login', previous.account);
    const video = await guest.ok('GET', `/api/videos/${previous.videoId}`);
    assert.equal((await fetch(BASE + video.playbackUrl)).status, 200);
    const found = await guest.ok('GET', `/api/search?q=${encodeURIComponent(video.title)}`);
    assert.ok(found.hits.some((h) => h.id === previous.videoId));
  });
});

describe('인증', () => {
  test('가입 응답과 쿠키', async () => {
    const r = await new User().req('POST', '/api/auth/login', { email: ` ${ownerAccount.email.toUpperCase()} `, password: ownerAccount.password });
    assert.equal(r.status, 200);
    assert.equal(r.body.displayName, ownerAccount.displayName);
    assert.equal(typeof r.body.userId, 'string');
    for (const part of [/HttpOnly/i, /SameSite=Lax/i, /Path=\//i, /Max-Age=604(800|799)/i]) assert.match(r.setCookie, part);
  });

  test('중복과 잘못된 입력', async () => {
    const fresh = new User();
    const dupEmail = await fresh.req('POST', '/api/auth/signup', { ...account('x'), email: ownerAccount.email });
    assert.deepEqual([dupEmail.status, dupEmail.body.code], [409, 'EMAIL_TAKEN']);
    const taken = { ...account('y'), handle: ownerAccount.handle };
    const dupHandle = await fresh.req('POST', '/api/auth/signup', taken);
    assert.deepEqual([dupHandle.status, dupHandle.body.code], [409, 'HANDLE_TAKEN']);
    const rolledBack = await fresh.req('POST', '/api/auth/login', taken);
    assert.deepEqual([rolledBack.status, rolledBack.body.code], [401, 'INVALID_CREDENTIALS'], '핸들이 겹치면 회원도 만들지 않는다');
    for (const bad of [{ handle: 'BAD!' }, { password: 'short' }, { email: 'not-email' }, { displayName: '' }]) {
      const r = await fresh.req('POST', '/api/auth/signup', { ...account('z'), ...bad });
      assert.deepEqual([r.status, r.body.code], [400, 'BAD_REQUEST'], JSON.stringify(bad));
    }
    const broken = await fresh.req('POST', '/api/auth/login', '{broken');
    assert.deepEqual([broken.status, broken.body.code], [400, 'BAD_REQUEST']);
  });

  test('로그인이 필요한 요청', async () => {
    for (const [method, path, body] of [
      ['GET', '/api/me'], ['GET', '/api/auth/session'], ['GET', '/api/studio/videos'], ['GET', '/api/studio/live'],
      ['POST', '/api/videos', { title: 'x' }], ['POST', '/api/auth/chat-token'], ['PUT', `/api/channels/${ctx.channel.id}/subscription`], ['DELETE', '/api/videos/none'],
    ]) {
      const r = await guest.req(method, path, body);
      assert.deepEqual([r.status, r.body.code], [401, 'UNAUTHORIZED'], `${method} ${path}`);
    }
  });

  test('잘못된 쿠키는 게스트, 잘못된 Bearer는 401', async () => {
    const u = new User();
    u.cookie = 'mss_at=broken';
    assert.equal((await u.req('GET', '/api/videos')).status, 200);
    assert.equal((await guest.req('GET', '/api/videos', undefined, { authorization: 'Bearer broken' })).status, 401);
  });

  test('로그아웃하면 토큰이 폐기된다', async () => {
    const u = new User();
    await u.ok('POST', '/api/auth/login', ownerAccount);
    const stolen = u.cookie;
    const out = await u.req('POST', '/api/auth/logout');
    assert.equal(out.status, 200);
    assert.equal(out.body, null);
    u.cookie = stolen;
    assert.equal((await u.req('GET', '/api/me')).status, 401);
  });

  test('채팅 토큰은 JWKS로 검증할 수 있고, 액세스 토큰으로는 못 쓴다', async () => {
    const { token, expiresAt } = await owner.ok('POST', '/api/auth/chat-token');
    const [header, claims] = token.split('.').slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url')));
    const { keys } = await guest.ok('GET', '/api/.well-known/jwks.json');
    assert.ok(keys.some((k) => k.kid === header.kid && !('d' in k)));
    assert.equal(header.alg, 'RS256');
    assert.equal(claims.iss, 'mss-api');
    assert.deepEqual([claims.aud].flat(), ['mss-chat']);
    assert.equal(claims.name, ownerAccount.displayName);
    assert.equal(claims.exp - claims.iat, 600);
    assert.ok(Date.parse(expiresAt) > Date.now());
    assert.equal((await guest.req('GET', '/api/me', undefined, { authorization: `Bearer ${token}` })).status, 401);
  });

  test('내부 경로는 밖에서 막힌다', async () => {
    assert.equal((await fetch(`${BASE}/internal/live/ready?path=live/x`, { method: 'POST' })).status, 404);
    assert.equal((await fetch(`${BASE}/actuator/health`)).status, 404);
  });
});

describe('채널과 구독', () => {
  test('조회와 수정', async () => {
    const c = await guest.ok('GET', `/api/channels/${ownerAccount.handle}`);
    assert.deepEqual(Object.keys(c).sort(), ['description', 'handle', 'id', 'isLive', 'liveTitle', 'name', 'subscriberCount']);
    const updated = await owner.ok('PATCH', '/api/studio/channel', { name: '  새 채널  ', description: '소개' });
    assert.deepEqual([updated.name, updated.description], ['새 채널', '소개']);
    assert.equal((await owner.ok('PATCH', '/api/studio/channel', { description: '' })).name, '새 채널', '안 보낸 항목은 그대로');
    const none = await guest.req('GET', '/api/channels/no_such');
    assert.deepEqual([none.status, none.body.code], [404, 'NOT_FOUND']);
  });

  test('구독은 여러 번 눌러도 한 번만 센다', async () => {
    const path = `/api/channels/${ctx.channel.id}/subscription`;
    const count = async () => (await guest.ok('GET', `/api/channels/${ownerAccount.handle}`)).subscriberCount;
    assert.deepEqual(await guest.ok('GET', path), { subscribed: false });
    await viewer.ok('PUT', path);
    await viewer.ok('PUT', path);
    assert.equal(await count(), 1);
    assert.deepEqual(await viewer.ok('GET', path), { subscribed: true });
    await viewer.ok('DELETE', path);
    await viewer.ok('DELETE', path);
    assert.equal(await count(), 0);
    assert.equal((await owner.req('PUT', path)).status, 400, '자기 채널');
  });
});

describe('업로드 → 변환 → 재생', () => {
  test('영상 생성과 업로드 검증', async () => {
    const title = `시험 영상 ${tag}`;
    const created = await owner.ok('POST', '/api/videos', { title, description: '설명', tags: [' 여행 ', '제주'] });
    const v = created.video;
    Object.assign(ctx, { videoId: v.id, title, token: created.uploadToken });
    assert.match(v.id, /^[\w-]{11}$/);
    assert.deepEqual([v.status, v.visibility, v.transcodeProgress], ['UPLOAD_PENDING', 'PUBLIC', 0]);
    assert.deepEqual(v.tags, ['여행', '제주']);
    assert.ok(!('playbackUrl' in v) && !('durationSec' in v), 'null 항목은 응답에서 빠진다');
    assert.equal(v.upload.uploadedBytes, 0);
    assert.ok(Date.parse(created.uploadTokenExpiresAt) > Date.now());

    assert.equal((await guest.req('GET', `/api/videos/${v.id}`)).status, 404, '처리 중인 영상은 남에게 안 보인다');
    assert.equal((await owner.req('GET', `/api/videos/${v.id}`)).status, 200);
    for (const bad of [{ title: '' }, { title: 'x'.repeat(101) }, { title: 'x', visibility: 'PRIVATE' }]) {
      assert.equal((await owner.req('POST', '/api/videos', bad)).status, 400);
    }

    assert.equal((await createUpload('broken', v.id, 100)).status, 401);
    assert.equal((await createUpload(ctx.token, 'other-video', 100)).status, 400);
    assert.equal((await createUpload(ctx.token, v.id, 100, 'image/png')).status, 415);
  });

  test('나눠서 올리고, 다시 시작하면 이전 시도는 지워진다', async () => {
    const first = await createUpload(ctx.token, ctx.videoId, sample.length);
    assert.equal(first.status, 201);
    const firstUrl = first.headers.get('location');
    assert.ok(firstUrl.includes(`/upload/${ctx.videoId}.`), firstUrl);
    await patchUpload(ctx.token, firstUrl, sample.subarray(0, 1000), 0);

    const { uploadToken } = await owner.ok('POST', `/api/videos/${ctx.videoId}/upload-token`);
    const url = (await createUpload(uploadToken, ctx.videoId, sample.length)).headers.get('location');
    assert.equal((await fetch(firstUrl, { method: 'HEAD', headers: tus(uploadToken) })).status, 404);
    assert.equal((await fetch(url, { method: 'DELETE', headers: tus('broken') })).status, 403, '남은 지울 수 없다');

    const half = sample.length >> 1;
    assert.equal((await patchUpload(uploadToken, url, sample.subarray(0, half), 0)).status, 204);
    await until('업로드 중 표시', async () => (await studioVideo(ctx.videoId)).status === 'UPLOADING');
    assert.equal((await fetch(url, { method: 'HEAD', headers: tus(uploadToken) })).headers.get('upload-offset'), String(half));
    assert.equal((await patchUpload(uploadToken, url, sample.subarray(half), half)).status, 204);
  });

  test('변환되어 공개된다', async () => {
    const v = await until('READY', async () => {
      const cur = await studioVideo(ctx.videoId);
      assert.notEqual(cur.status, 'FAILED', cur.failureReason);
      return cur.status === 'READY' && cur;
    }, 120);
    assert.deepEqual([v.transcodeProgress, v.durationSec, v.upload.uploadedBytes], [100, 6, sample.length]);

    const pub = await guest.ok('GET', `/api/videos/${ctx.videoId}`);
    assert.ok(!('upload' in pub) && !('transcodeProgress' in pub), '남에게는 처리 정보를 안 보여 준다');
    assert.equal(pub.channel.handle, ownerAccount.handle);
    const master = await (await fetch(BASE + pub.playbackUrl)).text();
    assert.ok(master.includes('720p/index.m3u8') && master.includes('480p/index.m3u8') && !master.includes('1080p'), master);
    assert.match(master, /RESOLUTION=1280x720/);
    const playlist = await (await fetch(`${BASE}/vod/${ctx.videoId}/720p/index.m3u8`)).text();
    assert.match(playlist, /seg_00001\.m4s[\s\S]*#EXT-X-ENDLIST/);
    const init = /#EXT-X-MAP:URI="([^"]+)"/.exec(playlist)[1];
    for (const file of [`720p/${init}`, '480p/seg_00000.m4s', 'thumbs/poster.jpg']) {
      assert.equal((await fetch(`${BASE}/vod/${ctx.videoId}/${file}`)).status, 200, file);
    }
    assert.equal((await owner.req('POST', `/api/videos/${ctx.videoId}/upload-token`)).status, 400, '끝난 영상에는 다시 못 올린다');
  });

  test('영상이 아닌 파일은 실패로 끝난다', async (t) => {
    if (process.env.SKIP_SLOW) return t.skip('SKIP_SLOW'); // 재시도 간격(30초 × 2) 때문에 1분 넘게 걸린다
    const { video, uploadToken } = await owner.ok('POST', '/api/videos', { title: '깨진 파일' });
    const data = Buffer.from('not a video');
    const url = (await createUpload(uploadToken, video.id, data.length)).headers.get('location');
    await patchUpload(uploadToken, url, data, 0);
    const failed = await until('FAILED', async () => {
      const cur = await studioVideo(video.id);
      return cur.status === 'FAILED' && cur;
    }, 120);
    assert.ok(failed.failureReason);
    await owner.ok('DELETE', `/api/videos/${video.id}`);
  });
});

describe('목록, 검색, 조회수, 댓글', () => {
  test('최신순 커서와 인기순', async () => {
    const page = await guest.ok('GET', `/api/videos?channelId=${ctx.channel.id}&limit=1`);
    assert.equal(page.items[0].id, ctx.videoId);
    assert.ok(!('nextCursor' in page));
    const all = [];
    for (let cursor = ''; ; ) {
      const p = await guest.ok('GET', `/api/videos?limit=1${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
      all.push(...p.items.map((v) => v.id));
      if (!p.nextCursor) break;
      cursor = p.nextCursor;
    }
    assert.equal(new Set(all).size, all.length, '커서로 넘겨도 겹치지 않는다');
    assert.ok(all.includes(ctx.videoId) && (!previous || all.includes(previous.videoId)), '빠진 영상이 없다');
    assert.equal((await guest.req('GET', '/api/videos?cursor=broken')).status, 400);
    assert.ok((await guest.ok('GET', '/api/videos?sort=popular')).items.length);
  });

  test('수정하면 검색에 반영되고, 일부 공개는 목록에서 빠진다', async () => {
    const path = `/api/videos/${ctx.videoId}`;
    const word = `바꾼제목${tag}`;
    const search = async () => (await guest.ok('GET', `/api/search?q=${encodeURIComponent(word)}`)).hits
      .filter((h) => h.id === ctx.videoId); // 오타 허용 때문에 이전 실행의 비슷한 제목도 나온다
    const listed = async () => (await guest.ok('GET', `/api/videos?channelId=${ctx.channel.id}`)).items.length;

    const updated = await owner.ok('PATCH', path, { title: word });
    assert.deepEqual([updated.title, updated.description], [word, '설명']);
    const [hit] = await until('검색 반영', async () => { const h = await search(); return h.length && h[0].title === word && h; });
    assert.equal(hit.channelHandle, ownerAccount.handle);
    assert.equal(typeof hit.publishedAt, 'number');

    await owner.ok('PATCH', path, { visibility: 'UNLISTED' });
    assert.equal(await listed(), 0);
    await until('검색 제거', async () => !(await search()).length);
    assert.equal((await guest.req('GET', path)).status, 200, '링크로는 볼 수 있다');
    await owner.ok('PATCH', path, { visibility: 'PUBLIC' });
    await until('검색 복구', async () => (await search()).length);

    assert.deepEqual([(await viewer.req('PATCH', path, { title: 'x' })).status, (await viewer.req('DELETE', path)).status], [403, 403]);
    const channels = await until('채널 검색', async () => { const r = await guest.ok('GET', `/api/search?type=channels&q=${ownerAccount.handle}`); return r.hits.length && r; });
    assert.equal(channels.hits[0].id, ctx.channel.id);
  });

  test('조회수와 일간 인기', async () => {
    for (let i = 0; i < 3; i++) assert.equal((await guest.req('POST', `/api/videos/${ctx.videoId}/views`)).status, 202);
    assert.ok((await guest.ok('GET', '/api/videos/trending')).some((v) => v.id === ctx.videoId));
    await until('조회수 반영', async () => (await guest.ok('GET', `/api/videos/${ctx.videoId}`)).viewCount === 3, 100);
    assert.equal((await guest.req('POST', '/api/events', { events: [{ type: 'play', videoId: ctx.videoId }] })).status, 202);
  });

  test('댓글', async () => {
    const path = `/api/videos/${ctx.videoId}/comments`;
    const made = [];
    for (const text of ['첫째', '둘째', '셋째']) made.push(await viewer.ok('POST', path, { text }));
    assert.equal(made[0].authorName, 'viewer 사용자');
    const p1 = await guest.ok('GET', `${path}?limit=2`);
    assert.deepEqual(p1.items.map((c) => c.text), ['셋째', '둘째']);
    const p2 = await guest.ok('GET', `${path}?limit=2&cursor=${p1.nextCursor}`);
    assert.deepEqual(p2.items.map((c) => c.text), ['첫째']);
    assert.equal((await viewer.req('POST', path, { text: '' })).status, 400);
    assert.equal((await viewer.req('POST', '/api/videos/none/comments', { text: 'x' })).status, 404);
    const mine = await owner.ok('POST', path, { text: '주인' });
    assert.equal((await viewer.req('DELETE', `/api/comments/${mine.id}`)).status, 403);
    for (const c of [...made, mine]) await owner.ok('DELETE', `/api/comments/${c.id}`); // 영상 주인은 남의 댓글도 지운다
    assert.deepEqual(await guest.ok('GET', path), { items: [] });
  });
});

describe('라이브와 채팅', () => {
  let ffmpeg;
  const live = () => guest.ok('GET', `/api/channels/${ownerAccount.handle}/live`);
  after(() => ffmpeg?.kill());

  test('스트림 키와 방송 정보', async () => {
    const info = await owner.ok('GET', '/api/studio/live');
    assert.equal(info.room, `ch_${ctx.channel.id}`);
    const rotated = await owner.ok('POST', '/api/studio/live/key');
    assert.notEqual(rotated.streamKey, info.streamKey);
    assert.match(rotated.streamKey, /^[\w-]{32}$/);
    assert.equal((await owner.ok('PATCH', '/api/studio/live', { title: ' 시험 방송 ' })).title, '시험 방송');
    const off = await live();
    assert.deepEqual([off.isLive, off.viewers, off.title], [false, 0, '시험 방송']);
    assert.ok(!('playbackUrl' in off));
    ctx.streamKey = rotated.streamKey;
  });

  test('방송을 시작하면 재생되고, 끝나면 다시보기가 된다', async () => {
    const publish = (key) =>
      spawn('docker', ['compose', 'exec', '-T', 'live-transcoder', 'ffmpeg', '-v', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-f', 'lavfi', '-i', 'sine=440',
        '-t', '15', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-f', 'flv', `rtmp://ingest:1935/live/${key}`], { stdio: 'ignore' });
    const exit = (p) => new Promise((r) => p.once('exit', r));
    assert.notEqual(await exit(publish('wrong-key')), 0, '잘못된 키는 거절');

    ffmpeg = publish(ctx.streamKey);
    const done = exit(ffmpeg);
    const on = await until('방송 시작', async () => { const l = await live(); return l.isLive && l; }, 30);
    assert.ok((await guest.ok('GET', '/api/lives')).some((l) => l.handle === ownerAccount.handle));
    await until('라이브 재생 목록', async () => (await fetch(BASE + on.playbackUrl)).ok, 30);
    await until('라이브 조각', async () => /seg_\d+\.m4s/.test(await (await fetch(`${BASE}/live/${ctx.channel.id}/720p/index.m3u8`)).text()), 30);
    assert.equal((await guest.ok('POST', `/api/lives/${ctx.channel.id}/heartbeat`, { viewerId: 'a' })).viewers, 1);
    assert.equal((await guest.ok('POST', `/api/lives/${ctx.channel.id}/heartbeat`, { viewerId: 'b' })).viewers, 2);
    assert.equal((await owner.req('POST', '/api/studio/live/key')).status, 400, '방송 중에는 키를 못 바꾼다');
    await done;
    await until('방송 종료', async () => !(await live()).isLive, 30);

    const vod = await until('다시보기', async () => (await owner.ok('GET', '/api/studio/videos')).find((v) => v.title.startsWith('시험 방송 (') && v.status === 'READY'), 120);
    assert.match(vod.title, /^시험 방송 \(\d{4}-\d\d-\d\d\)$/);
    assert.ok(vod.durationSec >= 8, `길이 ${vod.durationSec}`);
    assert.equal((await fetch(BASE + vod.playbackUrl)).status, 200);
    ctx.vodId = vod.id;
  });

  test('채팅 저장과 관리', async () => {
    const room = `ch_${ctx.channel.id}`;
    const ws = new WebSocket(`${BASE.replace('http', 'ws')}/ws`);
    const received = [];
    ws.onmessage = (e) => received.push(JSON.parse(e.data));
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const send = (type, data = {}, room) => ws.send(JSON.stringify({ v: 1, type, room, data }));
    const got = (what, fn) => until(what, async () => received.find(fn), 15);
    try {
      send('auth', { token: (await viewer.ok('POST', '/api/auth/chat-token')).token });
      await got('인증', (m) => m.type === 'auth.ok');
      send('room.join', {}, room);
      await got('입장', (m) => m.type === 'room.joined');
      send('chat.send', { text: `안녕 ${tag}` }, room);
      const recent = () => guest.ok('GET', `/api/chat/${room}/recent`);
      const [saved] = await until('채팅 저장', async () => { const r = await recent(); return r.length && r; });
      assert.deepEqual([saved.text, saved.name, typeof saved.ts], [`안녕 ${tag}`, 'viewer 사용자', 'number']);

      const system = (code) => got(code, (m) => m.type === 'chat.system' && m.data.code === code);
      await owner.ok('POST', '/api/studio/chat/slow', { seconds: 5 });
      assert.equal((await system('SLOW_MODE')).data.seconds, 5);
      await owner.ok('POST', '/api/studio/chat/slow', { seconds: 0 });
      await owner.ok('DELETE', `/api/studio/chat/messages/${saved.id}`);
      assert.equal((await system('DELETE')).data.messageId, saved.id);
      assert.deepEqual(await recent(), []);
      await owner.ok('POST', '/api/studio/chat/clear');
      await system('CLEAR');
      const { userId } = await viewer.ok('GET', '/api/auth/session');
      await owner.ok('POST', '/api/studio/chat/ban', { userId, seconds: 60 });
      assert.equal((await system('BAN')).data.userId, userId);
      await owner.ok('POST', '/api/studio/chat/unban', { userId });
      await system('UNBAN');
    } finally {
      ws.close();
    }
  });

  test('영상을 지우면 파일도 사라진다', async () => {
    await owner.ok('DELETE', `/api/videos/${ctx.vodId}`);
    assert.equal((await guest.req('GET', `/api/videos/${ctx.vodId}`)).status, 404);
    // 재생 목록은 Nginx가 잠깐 캐시할 수 있으므로 저장 폴더를 직접 본다
    const { stdout } = await compose('exec', '-T', 'transcoder', 'sh', '-c', `ls /data/storage/vod | grep -c -- '${ctx.vodId}' || true`);
    assert.equal(stdout.toString().trim(), '0');
  });
});
