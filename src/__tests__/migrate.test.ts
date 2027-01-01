import { describe, expect, test } from "bun:test";
import {
  PRISMA_7_SCHEMA,
  query,
  testServerUrl,
  withDatabase,
} from "../../tests/postgres";

const ROWS = `INSERT INTO transactions (id, date, wallet, amount, token_price, symbol) VALUES
  ('a', '2026-01-02 03:04:05.678', 'w1', 0.30000000000000004, 97123.4567890123, 'cbBTC'),
  ('b', '2026-01-03 00:00:00', 'w2', 5, 1e-9, 'SOL');`;

async function migrate(url: string): Promise<number> {
  const child = Bun.spawn(["bun", "src/migrate.ts"], {
    env: { ...process.env, DATABASE_URL: url },
    stdout: "ignore",
    stderr: "ignore",
  });
  return await child.exited;
}

// Every column, index, constraint and row outside Prisma's own schema.
async function snapshot(url: string) {
  return {
    schemas: await query(url, `SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'prisma' ORDER BY 1`),
    columns: await query(url, `SELECT table_schema, table_name, column_name, ordinal_position, data_type, character_maximum_length, datetime_precision, is_nullable, column_default FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog', 'information_schema', 'prisma') ORDER BY 1, 2, 4`),
    indexes: await query(url, `SELECT schemaname, indexdef FROM pg_indexes WHERE schemaname NOT IN ('pg_catalog', 'prisma') ORDER BY 2`),
    rows: await query(url, `SELECT xmin::text, * FROM transactions ORDER BY id`),
  };
}

async function signatures(url: string): Promise<number> {
  const [{ exists }] = await query<{ exists: boolean }>(
    url,
    `SELECT to_regclass('prisma.signatures') IS NOT NULL AS exists`
  );
  return exists ? (await query(url, `SELECT 1 FROM prisma.signatures WHERE space = 'app'`)).length : 0;
}

describe.skipIf(!testServerUrl)("start-up database check", () => {
  test.concurrent("creates the schema in an empty database, once", async () => {
    await withDatabase("", async (url) => {
      expect(await migrate(url)).toBe(0);
      await query(url, ROWS);
      const created = await snapshot(url);

      expect(await migrate(url)).toBe(0);
      expect(await snapshot(url)).toEqual(created);
      expect(await signatures(url)).toBe(1);
    });
  }, 60_000);

  test.concurrent("signs a matching Prisma 7 database and keeps its data", async () => {
    await withDatabase(PRISMA_7_SCHEMA + ROWS, async (url) => {
      const before = await snapshot(url);

      expect(await migrate(url)).toBe(0);
      expect(await migrate(url)).toBe(0);

      expect(await snapshot(url)).toEqual(before);
      expect(await signatures(url)).toBe(1);
    });
  }, 60_000);

  const drifts = {
    "a missing index": "DROP INDEX transactions_wallet_idx;",
    "an extra column": "ALTER TABLE transactions ADD COLUMN note text;",
    "a changed column type": "ALTER TABLE transactions ALTER COLUMN amount TYPE numeric;",
    "an extra table": "CREATE TABLE other (id int);",
  };
  for (const [name, drift] of Object.entries(drifts)) {
    test.concurrent(`refuses an unsigned database with ${name}`, async () => {
      await withDatabase(PRISMA_7_SCHEMA + ROWS + drift, async (url) => {
        const before = await snapshot(url);

        expect(await migrate(url)).not.toBe(0);

        expect(await snapshot(url)).toEqual(before);
        const prismaSchema = await query(url, `SELECT 1 FROM pg_namespace WHERE nspname = 'prisma'`);
        expect(prismaSchema).toEqual([]);
      });
    }, 60_000);
  }

  test.concurrent("refuses a signed database that drifted later", async () => {
    await withDatabase(PRISMA_7_SCHEMA + ROWS, async (url) => {
      expect(await migrate(url)).toBe(0);
      await query(url, "ALTER TABLE transactions ADD COLUMN note text;");
      const before = await snapshot(url);

      expect(await migrate(url)).not.toBe(0);

      expect(await snapshot(url)).toEqual(before);
    });
  }, 60_000);
});
