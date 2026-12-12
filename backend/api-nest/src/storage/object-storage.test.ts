import assert from 'node:assert/strict';
import { access, mkdtemp, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FsObjectStorage, S3ObjectStorage, videoIdOf, type ObjectStorage } from './object-storage';

test('tusd 파일 이름에서 영상 ID 추출', () => {
  for (const name of ['abcDEF123_-.Xy12ab34', 'abcDEF123_-.Xy12ab34.info', 'abcDEF123_-.Xy12ab34+multipart-id']) assert.equal(videoIdOf(name), 'abcDEF123_-');
});

test('fs 저장소 계약', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mss-api-'));
  const storage = new FsObjectStorage(dir);
  await contract(storage, async (key) => utimes(join(dir, key), 0, 0));
  await storage.put('vod/empty/a', Buffer.from('x'));
  await storage.deletePrefix('vod/empty/');
  await assert.rejects(access(join(dir, 'vod/empty')), '빈 폴더를 남기지 않는다');
  await assert.rejects(storage.put('../escape', Buffer.from('x')), /잘못된 키/);
});

// tests/storage-contract/run.sh 가 S3_TEST_ENDPOINT 를 넣어 준다
test('S3 저장소 계약', { skip: !process.env.S3_TEST_ENDPOINT && 'S3_TEST_ENDPOINT 없음' }, async () => {
  const storage = new S3ObjectStorage({
    endpoint: process.env.S3_TEST_ENDPOINT!,
    bucket: 'media',
    region: 'us-east-1',
    accessKey: process.env.S3_TEST_ACCESS_KEY!,
    secretKey: process.env.S3_TEST_SECRET_KEY!,
  });
  await contract(storage);
});

/** makeOld가 없는 저장소(S3)는 수정 시각을 바꿀 수 없으므로 기준 시각을 미래로 잡는다 */
async function contract(s: ObjectStorage, makeOld?: (key: string) => Promise<void>) {
  const put = (key: string, body = 'x') => s.put(key, Buffer.from(body), 'video/mp4');
  await put('vod/nest1/720p/seg_1.m4s', 'a');
  await put('vod/nest12/720p/seg_1.m4s');
  assert.equal((await s.get('vod/nest1/720p/seg_1.m4s')).toString(), 'a');
  await put('vod/nest1/720p/seg_1.m4s', 'b');
  assert.equal((await s.get('vod/nest1/720p/seg_1.m4s')).toString(), 'b', '덮어쓰기');

  await s.deletePrefix('vod/nest1/');
  assert.equal(await s.exists('vod/nest1/720p/seg_1.m4s'), false);
  assert.equal(await s.exists('vod/nest12/720p/seg_1.m4s'), true, '이름이 비슷한 다른 영상은 남아야 한다');
  await s.deletePrefix('vod/none/');
  await s.delete('vod/none/x');

  const keys = ['raw/known.a1', 'raw/orphan.b2', 'raw/orphan.b2.info'];
  for (const key of keys) await put(key);
  for (const key of keys) await makeOld?.(key);
  const olderThan = makeOld ? new Date() : new Date(Date.now() + 60_000);
  const isKnown = async (id: string) => id !== 'orphan';
  assert.equal(await s.cleanupOrphanUploads(new Date(0), isKnown), 0, '오래되지 않은 것은 지우지 않는다');
  assert.equal(await s.cleanupOrphanUploads(olderThan, isKnown), 2);
  assert.deepEqual([await s.exists('raw/known.a1'), await s.exists('raw/orphan.b2')], [true, false]);

  await s.deletePrefix('raw/known'); // raw/{videoId}로 시작하는 파일 모두
  assert.equal(await s.exists('raw/known.a1'), false);
}
