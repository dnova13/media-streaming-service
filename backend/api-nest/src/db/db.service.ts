import { Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { Pool, types, type PoolClient } from 'pg';
import { config } from '../config';
import { migrate } from './migrator';

/** SQL을 실행할 수 있는 것: DB 전체 또는 트랜잭션 */
export interface Sql {
  /** 열 이름은 camelCase로 바뀐다. 시각은 마이크로초까지 담은 ISO 문자열이다 */
  query<T>(text: string, params?: unknown[]): Promise<T[]>;
  one<T>(text: string, params?: unknown[]): Promise<T | null>;
  /** 바뀐 행 수를 돌려준다 */
  run(text: string, params?: unknown[]): Promise<number>;
}

// Date는 밀리초까지만 담아서 커서 비교가 어긋나므로 ISO 문자열로 다룬다 (연결 시간대는 UTC)
const parsers: Record<number, (v: string) => unknown> = {
  [types.builtins.INT8]: Number, // ID와 개수는 2^53보다 작다
  [types.builtins.TIMESTAMPTZ]: (v) => v.replace(' ', 'T').replace(/\+00(:00)?$/, 'Z'),
};

const camel = (row: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), v]));

function sqlOn(client: Pool | PoolClient): Sql {
  const query = async <T>(text: string, params: unknown[] = []) => (await client.query(text, params)).rows.map(camel) as T[];
  return {
    query,
    one: async <T>(text: string, params?: unknown[]) => (await query<T>(text, params))[0] ?? null,
    run: async (text, params = []) => (await client.query(text, params)).rowCount ?? 0,
  };
}

const dbUrl = new URL(config.db.url); // connectionString으로 넘기면 user, password 설정이 무시된다

@Injectable()
export class Db implements Sql, OnModuleInit, OnApplicationShutdown {
  private readonly pool = new Pool({
    host: dbUrl.hostname,
    port: Number(dbUrl.port || 5432),
    database: dbUrl.pathname.slice(1),
    user: config.db.user,
    password: config.db.password,
    options: '-c timezone=UTC',
    max: 10,
    types: { getTypeParser: ((oid: number, format?: 'text') => parsers[oid] ?? types.getTypeParser(oid, format)) as typeof types.getTypeParser },
  });
  private readonly sql = sqlOn(this.pool);
  readonly query = this.sql.query;
  readonly one = this.sql.one;
  readonly run = this.sql.run;

  async onModuleInit() {
    this.pool.on('error', () => {}); // 쉬던 연결이 끊긴 것. 다음 요청에서 새로 연결한다
    const client = await this.pool.connect();
    try {
      await migrate(client, config.db.migrationsDir);
    } finally {
      client.release();
    }
  }

  async onApplicationShutdown() {
    await this.pool.end();
  }

  /** 하나의 트랜잭션. block이 예외를 던지면 모두 되돌린다 */
  async tx<T>(block: (tx: Sql) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      const result = await block(sqlOn(client));
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch((err: Error) => (broken = err));
      throw e;
    } finally {
      client.release(broken);
    }
  }
}
