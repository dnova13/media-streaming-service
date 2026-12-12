import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { FsStore, S3Store, type Store } from './store.js';

const tempDir = () => mkdtemp(join(tmpdir(), 'mss-store-'));

test('fs 저장소 계약', async () => {
  const s = new FsStore(await tempDir());
  await contract(s);
  await assert.rejects(s.putFile('x', '../escape'), /잘못된 키/);
});

// tests/storage-contract/run.sh 가 S3_TEST_ENDPOINT 를 넣어 준다
test('S3 저장소 계약', { skip: !process.env.S3_TEST_ENDPOINT && 'S3_TEST_ENDPOINT 없음' }, async () => {
  await contract(
    new S3Store({
      endpoint: process.env.S3_TEST_ENDPOINT!,
      bucket: 'media',
      region: 'us-east-1',
      accessKey: process.env.S3_TEST_ACCESS_KEY!,
      secretKey: process.env.S3_TEST_SECRET_KEY!,
    }),
  );
});

async function contract(s: Store) {
  const read = async (key: string) => {
    try {
      const f = await s.fetch(key, await tempDir());
      const body = await readFile(f.path, 'utf8');
      await f.cleanup();
      return body;
    } catch {
      return null;
    }
  };
  const dir = await tempDir();
  for (const [name, body] of Object.entries({ 'master.m3u8': 'm', '720p/index.m3u8': 'i', '720p/seg_00000.m4s': 's' })) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), body);
  }
  for (const prefix of ['vod/node1/', 'vod/node12/']) await s.putDir(dir, prefix);
  assert.equal(await read('vod/node1/720p/seg_00000.m4s'), 's');

  await s.putFile(join(dir, 'master.m3u8'), 'vod/node1/720p/seg_00000.m4s');
  assert.equal(await read('vod/node1/720p/seg_00000.m4s'), 'm', '덮어쓰기');

  await s.deletePrefix('vod/node1/');
  assert.equal(await read('vod/node1/master.m3u8'), null, 'prefix 삭제');
  assert.equal(await read('vod/node12/master.m3u8'), 'm', '이름이 비슷한 다른 영상은 남아야 한다');
  await s.deletePrefix('vod/none/'); // 없는 prefix 삭제는 성공해야 한다
}
