import pg from "pg";

// Server for tests that need a real PostgreSQL, with rights to create databases.
export const testServerUrl = process.env.TEST_DATABASE_URL;

// What `prisma db push` from Prisma ORM 7 built for prisma/schema.prisma.
export const PRISMA_7_SCHEMA = `
  CREATE TABLE "transactions" (
    "id" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "wallet" VARCHAR(64) NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "token_price" DOUBLE PRECISION NOT NULL,
    "symbol" VARCHAR(16) NOT NULL,
    CONSTRAINT "transactions_pkey" PRIMARY KEY ("id")
  );
  CREATE INDEX "transactions_wallet_idx" ON "transactions"("wallet");`;

export async function query<T extends pg.QueryResultRow>(
  url: string,
  sql: string
): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

export async function withDatabase(
  setupSql: string,
  run: (url: string) => Promise<void>
): Promise<void> {
  if (!testServerUrl) throw new Error("TEST_DATABASE_URL is not set");
  const name = `test_${crypto.randomUUID().replaceAll("-", "")}`;
  const url = new URL(testServerUrl);
  url.pathname = `/${name}`;

  await query(testServerUrl, `CREATE DATABASE ${name}`);
  try {
    if (setupSql) await query(url.href, setupSql);
    await run(url.href);
  } finally {
    await query(testServerUrl, `DROP DATABASE ${name} WITH (FORCE)`);
  }
}
