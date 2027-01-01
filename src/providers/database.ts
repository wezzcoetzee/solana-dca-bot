import postgres from "@prisma/orm-postgres/runtime";
import { contractFromJson } from "@prisma/orm-postgres/static";
import * as dotenv from "dotenv";
import type { Contract } from "../../prisma/contract.d.ts";
import contractJson from "../../prisma/contract.json" with { type: "json" };
import type { ITransactionRepository, Transaction } from "../interfaces";

dotenv.config();

function createClient(url: string) {
  return postgres({ contract: contractFromJson<Contract>(contractJson), url });
}

export default class DatabaseProvider implements ITransactionRepository {
  private constructor(private db: ReturnType<typeof createClient>) {}

  static async create(): Promise<DatabaseProvider> {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error("DATABASE_URL environment variable is not set");
    }

    const db = createClient(databaseUrl);
    await db.connect();
    return new DatabaseProvider(db);
  }

  async insertTransactionAsync(
    signature: string,
    wallet: string,
    amount: number,
    tokenPrice: number,
    symbol: string
  ): Promise<void> {
    await this.db.orm.public.Transaction.createAll(
      [{ id: signature, wallet, amount, tokenPrice, symbol }],
      { onConflict: "skip", conflictOn: ["id"] }
    );
    console.log("Database: Transaction saved");
  }

  async getTransactionsAsync(wallet: string): Promise<Transaction[]> {
    return await this.db.orm.public.Transaction.where({ wallet }).all();
  }

  async disconnect(): Promise<void> {
    await this.db.close();
  }
}
