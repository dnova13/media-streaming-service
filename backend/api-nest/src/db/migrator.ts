import { Logger } from '@nestjs/common';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import type { PoolClient } from 'pg';

const LOCK_ID = 7_406_001; // 동시에 두 번 실행되지 않게 하는 advisory lock

/**
 * Spring 버전의 Flyway SQL(V1__init.sql 등)을 적용한다.
 * 적용 기록을 Flyway와 같은 표(flyway_schema_history)와 같은 체크섬으로 남겨서, 어느 서버로 바꿔도 이어서 쓸 수 있다.
 */
export async function migrate(client: PoolClient, dir: string): Promise<void> {
  const log = new Logger('migrate');
  await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS flyway_schema_history (
        installed_rank INT           NOT NULL CONSTRAINT flyway_schema_history_pk PRIMARY KEY,
        version        VARCHAR(50),
        description    VARCHAR(200)  NOT NULL,
        type           VARCHAR(20)   NOT NULL,
        script         VARCHAR(1000) NOT NULL,
        checksum       INT,
        installed_by   VARCHAR(100)  NOT NULL,
        installed_on   TIMESTAMP     NOT NULL DEFAULT now(),
        execution_time INT           NOT NULL,
        success        BOOLEAN       NOT NULL
      );
      CREATE INDEX IF NOT EXISTS flyway_schema_history_s_idx ON flyway_schema_history (success);
    `);
    const { rows } = await client.query('SELECT version, checksum, success FROM flyway_schema_history WHERE version IS NOT NULL');
    const applied = new Map(rows.map((r) => [r.version as string, r as { checksum: number; success: boolean }]));

    for (const m of await listMigrations(dir)) {
      const done = applied.get(m.version);
      if (done) {
        if (!done.success) throw new Error(`실패한 마이그레이션이 남아 있습니다: ${m.script}`);
        if (done.checksum !== m.checksum) throw new Error(`이미 적용한 마이그레이션이 수정됐습니다: ${m.script}`);
        continue;
      }
      const started = Date.now();
      await client.query('BEGIN');
      try {
        await client.query(m.sql);
        await client.query(
          `INSERT INTO flyway_schema_history (installed_rank, version, description, type, script, checksum, installed_by, execution_time, success)
           SELECT COALESCE(MAX(installed_rank), 0) + 1, $1, $2, 'SQL', $3, $4, current_user, $5, TRUE FROM flyway_schema_history`,
          [m.version, m.description, m.script, m.checksum, Date.now() - started],
        );
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      }
      log.log(`마이그레이션 적용: ${m.script}`);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]);
  }
}

async function listMigrations(dir: string) {
  const files = (await readdir(dir)).flatMap((script) => {
    const m = /^V([0-9._]+)__(.+)\.sql$/.exec(script);
    return m ? [{ script, version: m[1]!.replaceAll('_', '.'), description: m[2]!.replaceAll('_', ' ') }] : [];
  });
  if (!files.length) throw new Error(`마이그레이션 파일이 없습니다: ${dir}`);
  files.sort((a, b) => a.version.localeCompare(b.version, 'en', { numeric: true }));
  return Promise.all(
    files.map(async (f) => {
      const sql = (await readFile(join(dir, f.script), 'utf8')).replace(/^﻿/, '');
      return { ...f, sql, checksum: flywayChecksum(sql) };
    }),
  );
}

/** Flyway의 체크섬: 줄바꿈을 뺀 각 줄을 이어서 계산한 CRC32 (부호 있는 32비트) */
export function flywayChecksum(sql: string): number {
  const lines = sql.split(/\r\n|\r|\n/);
  return lines.reduce((crc, line) => crc32(line, crc), 0) | 0;
}
