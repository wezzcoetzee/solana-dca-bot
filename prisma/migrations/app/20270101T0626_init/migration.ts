#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/eb8c1e90787c77094b3891b995de3d93a07f67d2256f6ebfc0f844e8c545798f/contract';
import endContract from '../../snapshots/eb8c1e90787c77094b3891b995de3d93a07f67d2256f6ebfc0f844e8c545798f/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, fn, primaryKey, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<never, End> {
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createSchema({ schema: 'public' }),
      this.createTable({
        schema: 'public',
        table: 'transactions',
        columns: [
          col('amount', 'float8', { notNull: true, codecRef: { codecId: 'pg/float8@1' } }),
          col('date', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('symbol', 'character varying(16)', {
            notNull: true,
            codecRef: { codecId: 'sql/varchar@1', typeParams: { length: 16 } },
          }),
          col('token_price', 'float8', { notNull: true, codecRef: { codecId: 'pg/float8@1' } }),
          col('wallet', 'character varying(64)', {
            notNull: true,
            codecRef: { codecId: 'sql/varchar@1', typeParams: { length: 64 } },
          }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createIndex({
        schema: 'public',
        table: 'transactions',
        index: 'transactions_wallet_idx',
        columns: ['wallet'],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
