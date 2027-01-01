import { afterEach, describe, expect, test } from "bun:test";
import {
  PRISMA_7_SCHEMA,
  query,
  testServerUrl,
  withDatabase,
} from "../../../tests/postgres";
import DatabaseProvider from "../database";

const originalUrl = process.env.DATABASE_URL;

async function withProvider(
  run: (provider: DatabaseProvider, url: string) => Promise<void>
): Promise<void> {
  await withDatabase(PRISMA_7_SCHEMA, async (url) => {
    process.env.DATABASE_URL = url;
    const provider = await DatabaseProvider.create();
    try {
      await run(provider, url);
    } finally {
      await provider.disconnect();
    }
  });
}

describe("DatabaseProvider", () => {
  afterEach(() => {
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  test("requires DATABASE_URL", async () => {
    delete process.env.DATABASE_URL;

    await expect(DatabaseProvider.create()).rejects.toThrow("DATABASE_URL");
  });

  describe.skipIf(!testServerUrl)("against PostgreSQL", () => {
    test("stores doubles without losing precision, with the signature as id, and fills date", async () => {
      await withProvider(async (provider, url) => {
        const start = Date.now();
        await provider.insertTransactionAsync("sig1", "wallet1", 0.1 + 0.2, 97123.4567890123, "cbBTC");

        const [row] = await query<Record<string, string>>(
          url,
          `SELECT id, amount::text, token_price::text, symbol, abs(extract(epoch FROM date) * 1000 - ${start})::int AS age FROM transactions`
        );
        expect(row).toMatchObject({
          amount: "0.30000000000000004",
          token_price: "97123.4567890123",
          symbol: "cbBTC",
        });
        expect(row.id).toBe("sig1");
        expect(Number(row.age)).toBeLessThan(10_000);
      });
    });

    test("returns only the wallet's transactions, with Date and number values", async () => {
      await withProvider(async (provider, url) => {
        await query(
          url,
          `INSERT INTO transactions VALUES
            ('1', '2024-01-01 12:34:56.789', 'wallet1', 100, 1e-9, 'BTC'),
            ('2', '2024-01-02', 'wallet2', 200, 55000, 'ETH')`
        );

        expect(await provider.getTransactionsAsync("wallet1")).toEqual([
          {
            id: "1",
            date: new Date("2024-01-01T12:34:56.789Z"),
            wallet: "wallet1",
            amount: 100,
            tokenPrice: 1e-9,
            symbol: "BTC",
          },
        ]);
      });
    });

    test("returns an empty array when the wallet has no transactions", async () => {
      await withProvider(async (provider) => {
        expect(await provider.getTransactionsAsync("wallet1")).toEqual([]);
      });
    });

    test("handles multiple inserts", async () => {
      await withProvider(async (provider) => {
        await provider.insertTransactionAsync("sig1", "wallet1", 100, 50000, "BTC");
        await provider.insertTransactionAsync("sig2", "wallet1", 200, 55000, "ETH");

        const amounts = (await provider.getTransactionsAsync("wallet1")).map((t) => t.amount);
        expect(amounts.sort()).toEqual([100, 200]);
      });
    });

    test("keeps one row when a save is repeated", async () => {
      await withProvider(async (provider) => {
        await provider.insertTransactionAsync("sig1", "wallet1", 100, 50000, "BTC");
        await provider.insertTransactionAsync("sig1", "wallet1", 100, 50000, "BTC");

        expect(await provider.getTransactionsAsync("wallet1")).toHaveLength(1);
      });
    });

    test("rejects when the database rejects the row", async () => {
      await withProvider(async (provider) => {
        await expect(
          provider.insertTransactionAsync("sig1", "wallet1", 1, 1, "a symbol that is too long")
        ).rejects.toThrow();
      });
    });
  });
});
