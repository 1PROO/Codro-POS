import type { DbConnection } from '@codro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDbConnection, truncateAllTables } from '../test-helpers.ts';
import { runStoreDaySimulation } from './store-day-simulator.ts';

describe('store day simulator (small CI preset)', () => {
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

  it('simulates ~200 sales across 60 products & 3 cashiers and passes all 10 oracle invariants', async () => {
    const result = await runStoreDaySimulation(conn, {
      seed: 20260401,
      targetSalesCount: 200,
      concurrentBatchSize: 3,
      stockReceiveIntervalSales: 40,
      allowCostEditMidDay: true,
    });

    console.info(
      `[store-day small] committedSales=${result.committedSalesCount}, failedAttempts=${result.failedAttemptCount}, replays=${result.idempotentReplayCount}, conflicts=${result.idempotencyConflictCount}, receives=${result.stockReceiveCount}, durationMs=${result.durationMs}`,
    );

    expect(result.committedSalesCount).toBeGreaterThanOrEqual(200);
    expect(result.idempotentReplayCount).toBeGreaterThanOrEqual(3);
    expect(result.idempotencyConflictCount).toBeGreaterThanOrEqual(3);
    expect(result.failedAttemptCount).toBeGreaterThanOrEqual(6);
    expect(result.stockReceiveCount).toBeGreaterThanOrEqual(6);
    expect(result.oracleReport.committedSalesCount).toBe(
      result.committedSalesCount,
    );
  }, 60_000);
});
