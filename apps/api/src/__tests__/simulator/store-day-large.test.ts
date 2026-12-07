import type { DbConnection } from '@codro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDbConnection, truncateAllTables } from '../test-helpers.ts';
import { runStoreDaySimulation } from './store-day-simulator.ts';

describe('store day simulator (large 2,500+ sales preset)', () => {
  let conn: DbConnection;

  beforeAll(() => {
    conn = createTestDbConnection();
  });

  beforeEach(async () => {
    await truncateAllTables(conn.db);
  }, 20_000);

  afterAll(async () => {
    await conn.close();
  }, 20_000);

  it('simulates 2,500+ sales across 60 products & 3 cashiers and passes all 10 oracle invariants', async () => {
    const result = await runStoreDaySimulation(conn, {
      seed: 20260402,
      targetSalesCount: 2550,
      concurrentBatchSize: 3,
      stockReceiveIntervalSales: 250,
      allowCostEditMidDay: true,
    });

    console.info(
      `[store-day large] committedSales=${result.committedSalesCount}, failedAttempts=${result.failedAttemptCount}, replays=${result.idempotentReplayCount}, conflicts=${result.idempotencyConflictCount}, receives=${result.stockReceiveCount}, durationMs=${result.durationMs}`,
    );

    expect(result.committedSalesCount).toBeGreaterThanOrEqual(2500);
    expect(result.idempotentReplayCount).toBeGreaterThanOrEqual(8);
    expect(result.idempotencyConflictCount).toBeGreaterThanOrEqual(8);
    expect(result.failedAttemptCount).toBeGreaterThanOrEqual(20);
    expect(result.stockReceiveCount).toBeGreaterThanOrEqual(20);
    expect(result.oracleReport.committedSalesCount).toBe(
      result.committedSalesCount,
    );
  }, 300_000);
});
