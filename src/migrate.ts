import pg from "pg";
import * as dotenv from "dotenv";

dotenv.config();

// Start-up database check. It creates the schema in an empty database and signs
// an existing one that matches the contract exactly. Anything else, such as a
// drifted schema, stops the bot before the database is changed.

interface VerifyReport {
  diagnostics: { code: string }[];
}

function prisma(...args: string[]) {
  return Bun.spawnSync(["bunx", "--bun", "prisma", ...args], {
    stdout: "pipe",
    stderr: "inherit",
  });
}

function run(...args: string[]): void {
  const { exitCode, stdout } = prisma(...args);
  process.stdout.write(stdout);
  if (exitCode !== 0) {
    throw new Error(`prisma ${args.join(" ")} exited with code ${exitCode}`);
  }
}

async function isEmpty(connectionString: string): Promise<boolean> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const { rowCount } = await client.query(
      `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname NOT IN ('information_schema', 'prisma')
         AND n.nspname NOT LIKE 'pg\\_%' LIMIT 1`
    );
    return rowCount === 0;
  } finally {
    await client.end();
  }
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL environment variable is not set");
}

const { exitCode, stdout } = prisma("db", "verify", "--strict", "--json");
if (exitCode === 0) {
  console.log("Database matches the contract");
} else {
  const report: VerifyReport = JSON.parse(stdout.toString());
  const unsigned = report.diagnostics.some(
    (d) => d.code === "CONTRACT.SIGNATURE_MISSING"
  );
  if (!unsigned) {
    console.error(stdout.toString());
    throw new Error("Database check failed; nothing was changed");
  }

  if (await isEmpty(databaseUrl)) {
    run("db", "migrate", "--no-advance-ref");
  } else {
    run("db", "verify", "--schema-only", "--strict");
    run("db", "sign", "--no-advance-ref");
  }
}
