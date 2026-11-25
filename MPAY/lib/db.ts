import { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type Sql = {
  execute(script: string): Promise<void>;
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    statement: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
};
export type Database = Sql & {
  transaction<T>(work: (tx: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

export async function connect(
  url?: string,
  previewPath?: string,
): Promise<Database> {
  if (!url && !previewPath)
    throw new Error('Set DATABASE_URL or MPAY_PREVIEW_DB.');
  if (!url) {
    const postgres = new PGlite(previewPath);
    await postgres.waitReady;
    return {
      execute: async (script) => {
        await postgres.exec(script);
      },
      query: (statement, params) => postgres.query(statement, params),
      transaction: (work) =>
        postgres.transaction((tx) =>
          work({
            execute: async (script) => {
              await tx.exec(script);
            },
            query: (statement, params) => tx.query(statement, params),
          }),
        ),
      close: () => postgres.close(),
    };
  }

  const pool = new Pool({ connectionString: url, max: 10 });
  return {
    execute: async (script) => {
      await pool.query(script);
    },
    query: (statement, params) => pool.query(statement, params),
    async transaction(work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work({
          execute: async (script) => {
            await client.query(script);
          },
          query: (statement, params) => client.query(statement, params),
        });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

export async function migrate(db: Database) {
  const sql = await readFile(
    path.join(process.cwd(), 'lib/schema.sql'),
    'utf8',
  );
  await db.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(481028)');
    await tx.execute(sql);
  });
}

const runtime = globalThis as typeof globalThis & {
  mpayDb?: Promise<Database>;
};
export function database() {
  if (!runtime.mpayDb) {
    runtime.mpayDb = (async () => {
      const db = await connect(
        process.env.DATABASE_URL,
        process.env.MPAY_PREVIEW_DB,
      );
      if (!process.env.DATABASE_URL) await migrate(db);
      return db;
    })().catch((error) => {
      delete runtime.mpayDb;
      throw error;
    });
  }
  return runtime.mpayDb;
}
