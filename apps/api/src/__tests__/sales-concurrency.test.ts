import {
  and,
  asc,
  eq,
  initializeStore,
  sales,
  stockLevels,
  stockMovements,
  storeSequences,
  type DbConnection,
} from '@codro/db';
import {
  computeEan13CheckDigit,
  createSaleCashierResponseSchema,
  createSaleManagerResponseSchema,
  formatMilli,
  parseQuantityToMilli,
  type CreateSaleCashierResponse,
  type CreateSaleManagerResponse,
  type ProductManagerDto,
} from '@codro/shared';
import type { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '../types.ts';
import {
  createTestApp,
  createTestDbConnection,
  loginAs,
  makeBindings,
  seedStore,
  seedUser,
  truncateAllTables,
} from './test-helpers.ts';

async function postJson(
  app: Hono<AppEnv>,
  path: string,
  cookie: string,
  body: unknown,
): Promise<Response> {
  return app.request(
    path,
    {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    makeBindings(),
  );
}

async function patchJson(
  app: Hono<AppEnv>,
  path: string,
  cookie: string,
  body: unknown,
): Promise<Response> {
  return app.request(
    path,
    {
      method: 'PATCH',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    makeBindings(),
  );
}

describe('sales multi-connection concurrency & atomicity suite', () => {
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

  it('1. Unit last-item race: 1.000 stock -> 2 concurrent sales -> 1x 201, 1x 409 INSUFFICIENT_STOCK, final stock 0.000', async () => {
    const conn1 = createTestDbConnection();
    const conn2 = createTestDbConnection();

    try {
      const store = await seedStore(
        conn.db,
        'متجر آخر قطعة',
        'Last Unit Store',
      );
      await initializeStore(conn.db, store.id);
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'owner_u1',
        fullName: 'Owner U1',
        role: 'owner',
        password: 'Password123!',
      });
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'cashier_u1',
        fullName: 'Cashier U1',
        role: 'cashier',
        password: 'Password123!',
      });
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'cashier_u2',
        fullName: 'Cashier U2',
        role: 'cashier',
        password: 'Password123!',
      });

      const { app: app1 } = createTestApp(conn1.db);
      const { app: app2 } = createTestApp(conn2.db);

      const ownerCookie = (await loginAs(app1, 'owner_u1', 'Password123!'))
        .cookie;
      const cashier1Cookie = (await loginAs(app1, 'cashier_u1', 'Password123!'))
        .cookie;
      const cashier2Cookie = (await loginAs(app2, 'cashier_u2', 'Password123!'))
        .cookie;

      expect(
        (
          await postJson(app1, '/api/shifts/open', cashier1Cookie, {
            openingCashPiastres: 0,
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await postJson(app2, '/api/shifts/open', cashier2Cookie, {
            openingCashPiastres: 0,
          })
        ).status,
      ).toBe(201);

      const prodRes = await postJson(app1, '/api/products', ownerCookie, {
        sku: 'LAST-UNIT-1',
        nameAr: 'آخر علبة',
        slug: 'last-unit-1',
        costPricePiastres: 1000,
        sellingPricePiastres: 1500,
        initialStock: '1.000',
      });
      expect(prodRes.status).toBe(201);
      const { product } = (await prodRes.json()) as {
        product: ProductManagerDto;
      };

      const [resA, resB] = await Promise.all([
        postJson(app1, '/api/sales', cashier1Cookie, {
          idempotencyKey: 'last-unit-a',
          items: [{ productId: product.id, quantity: '1' }],
          payments: [{ method: 'cash', amountPiastres: 1500 }],
        }),
        postJson(app2, '/api/sales', cashier2Cookie, {
          idempotencyKey: 'last-unit-b',
          items: [{ productId: product.id, quantity: '1' }],
          payments: [{ method: 'cash', amountPiastres: 1500 }],
        }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);

      const rejectedRes = resA.status === 409 ? resA : resB;
      const errBody = (await rejectedRes.json()) as { error: { code: string } };
      expect(errBody.error.code).toBe('INSUFFICIENT_STOCK');

      const [level] = await conn.db
        .select()
        .from(stockLevels)
        .where(
          and(
            eq(stockLevels.storeId, store.id),
            eq(stockLevels.productId, product.id),
          ),
        );
      expect(formatMilli(parseQuantityToMilli(level!.quantity))).toBe('0.000');

      const storeSales = await conn.db
        .select()
        .from(sales)
        .where(eq(sales.storeId, store.id));
      expect(storeSales).toHaveLength(1);
      expect(storeSales[0]!.invoiceNumber).toBe(1n);

      const saleMovements = await conn.db
        .select()
        .from(stockMovements)
        .where(
          and(
            eq(stockMovements.storeId, store.id),
            eq(stockMovements.productId, product.id),
            eq(stockMovements.movementType, 'sale'),
          ),
        );
      expect(saleMovements).toHaveLength(1);
      expect(saleMovements[0]!.quantityDelta).toBe('-1.000');
      expect(saleMovements[0]!.quantityBefore).toBe('1.000');
      expect(saleMovements[0]!.quantityAfter).toBe('0.000');
    } finally {
      await Promise.all([conn1.close(), conn2.close()]);
    }
  }, 25_000);

  it('2. Fractional kg race: 1.000 kg -> 2 concurrent 0.600 kg -> 1x 201, 1x 409 INSUFFICIENT_STOCK, final stock 0.400', async () => {
    const conn1 = createTestDbConnection();
    const conn2 = createTestDbConnection();

    try {
      const store = await seedStore(conn.db, 'متجر الوزن', 'Weight Race Store');
      await initializeStore(conn.db, store.id);
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'owner_w1',
        fullName: 'Owner W1',
        role: 'owner',
        password: 'Password123!',
      });
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'cashier_w1',
        fullName: 'Cashier W1',
        role: 'cashier',
        password: 'Password123!',
      });
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'cashier_w2',
        fullName: 'Cashier W2',
        role: 'cashier',
        password: 'Password123!',
      });

      const { app: app1 } = createTestApp(conn1.db);
      const { app: app2 } = createTestApp(conn2.db);

      const ownerCookie = (await loginAs(app1, 'owner_w1', 'Password123!'))
        .cookie;
      const cashier1Cookie = (await loginAs(app1, 'cashier_w1', 'Password123!'))
        .cookie;
      const cashier2Cookie = (await loginAs(app2, 'cashier_w2', 'Password123!'))
        .cookie;

      expect(
        (
          await patchJson(
            app1,
            '/api/store/features/weighted_items',
            ownerCookie,
            {
              enabled: true,
            },
          )
        ).status,
      ).toBe(200);

      expect(
        (
          await postJson(app1, '/api/shifts/open', cashier1Cookie, {
            openingCashPiastres: 0,
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await postJson(app2, '/api/shifts/open', cashier2Cookie, {
            openingCashPiastres: 0,
          })
        ).status,
      ).toBe(201);

      const prodRes = await postJson(app1, '/api/products', ownerCookie, {
        sku: 'W-CHEESE',
        nameAr: 'جبنة شيدر',
        slug: 'cheddar-kg',
        soldBy: 'weight',
        unitType: 'kg',
        costPricePiastres: 10000,
        sellingPricePiastres: 20000, // 0.600 kg = 12000 piastres
        initialStock: '1.000',
      });
      expect(prodRes.status).toBe(201);
      const { product } = (await prodRes.json()) as {
        product: ProductManagerDto;
      };

      const [resA, resB] = await Promise.all([
        postJson(app1, '/api/sales', cashier1Cookie, {
          idempotencyKey: 'weight-race-a',
          items: [{ productId: product.id, quantity: '0.600' }],
          payments: [{ method: 'cash', amountPiastres: 12000 }],
        }),
        postJson(app2, '/api/sales', cashier2Cookie, {
          idempotencyKey: 'weight-race-b',
          items: [{ productId: product.id, quantity: '0.600' }],
          payments: [{ method: 'cash', amountPiastres: 12000 }],
        }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);

      const rejectedRes = resA.status === 409 ? resA : resB;
      expect(
        ((await rejectedRes.json()) as { error: { code: string } }).error.code,
      ).toBe('INSUFFICIENT_STOCK');

      const [level] = await conn.db
        .select()
        .from(stockLevels)
        .where(
          and(
            eq(stockLevels.storeId, store.id),
            eq(stockLevels.productId, product.id),
          ),
        );
      expect(formatMilli(parseQuantityToMilli(level!.quantity))).toBe('0.400');

      const storeSales = await conn.db
        .select()
        .from(sales)
        .where(eq(sales.storeId, store.id));
      expect(storeSales).toHaveLength(1);

      const saleMovements = await conn.db
        .select()
        .from(stockMovements)
        .where(
          and(
            eq(stockMovements.storeId, store.id),
            eq(stockMovements.productId, product.id),
            eq(stockMovements.movementType, 'sale'),
          ),
        );
      expect(saleMovements).toHaveLength(1);
      expect(saleMovements[0]!.quantityDelta).toBe('-0.600');
      expect(saleMovements[0]!.quantityAfter).toBe('0.400');
    } finally {
      await Promise.all([conn1.close(), conn2.close()]);
    }
  }, 25_000);

  it('3. Same idempotency_key + SAME payload race -> both fulfill (201/200) with identical sale.id & invoiceNumber, zero 409, stock deducted once', async () => {
    const conn1 = createTestDbConnection();
    const conn2 = createTestDbConnection();

    try {
      const store = await seedStore(conn.db, 'متجر عدم التكرار', 'Idem Store');
      await initializeStore(conn.db, store.id);
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'owner_id1',
        fullName: 'Owner Id1',
        role: 'owner',
        password: 'Password123!',
      });
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'cashier_id1',
        fullName: 'Cashier Id1',
        role: 'cashier',
        password: 'Password123!',
      });

      const { app: app1 } = createTestApp(conn1.db);
      const { app: app2 } = createTestApp(conn2.db);

      const ownerCookie = (await loginAs(app1, 'owner_id1', 'Password123!'))
        .cookie;
      const cashierCookie = (await loginAs(app1, 'cashier_id1', 'Password123!'))
        .cookie;

      expect(
        (
          await postJson(app1, '/api/shifts/open', cashierCookie, {
            openingCashPiastres: 0,
          })
        ).status,
      ).toBe(201);

      const prodRes = await postJson(app1, '/api/products', ownerCookie, {
        sku: 'IDEM-PROD',
        nameAr: 'منتج عدم التكرار',
        slug: 'idem-prod',
        costPricePiastres: 500,
        sellingPricePiastres: 1000,
        initialStock: '1.000',
      });
      const { product } = (await prodRes.json()) as {
        product: ProductManagerDto;
      };

      const payload1 = {
        idempotencyKey: 'double-click-key-1',
        items: [{ productId: product.id, quantity: '1' }],
        payments: [{ method: 'cash', amountPiastres: 1000 }],
      };
      // Semantically identical payload with explicit optional defaults & reordered keys
      const payload2 = {
        payments: [{ amountPiastres: 1000, method: 'cash' }],
        cartDiscountPiastres: 0,
        items: [{ discountPiastres: 0, quantity: '1', productId: product.id }],
        idempotencyKey: 'double-click-key-1',
      };

      const [res1, res2] = await Promise.all([
        postJson(app1, '/api/sales', cashierCookie, payload1),
        postJson(app2, '/api/sales', cashierCookie, payload2),
      ]);

      expect([res1.status, res2.status].sort((a, b) => a - b)).toEqual([
        200, 201,
      ]);

      const body1 = (await res1.json()) as CreateSaleCashierResponse;
      const body2 = (await res2.json()) as CreateSaleCashierResponse;
      expect(createSaleCashierResponseSchema.safeParse(body1).success).toBe(
        true,
      );
      expect(createSaleCashierResponseSchema.safeParse(body2).success).toBe(
        true,
      );

      expect(body1.sale.id).toBe(body2.sale.id);
      expect(body1.sale.invoiceNumber).toBe(1);
      expect(body2.sale.invoiceNumber).toBe(1);
      expect([body1.idempotentReplay, body2.idempotentReplay].sort()).toEqual([
        false,
        true,
      ]);

      const [level] = await conn.db
        .select()
        .from(stockLevels)
        .where(
          and(
            eq(stockLevels.storeId, store.id),
            eq(stockLevels.productId, product.id),
          ),
        );
      expect(formatMilli(parseQuantityToMilli(level!.quantity))).toBe('0.000');

      const storeSales = await conn.db
        .select()
        .from(sales)
        .where(eq(sales.storeId, store.id));
      expect(storeSales).toHaveLength(1);

      const saleMovements = await conn.db
        .select()
        .from(stockMovements)
        .where(
          and(
            eq(stockMovements.storeId, store.id),
            eq(stockMovements.productId, product.id),
            eq(stockMovements.movementType, 'sale'),
          ),
        );
      expect(saleMovements).toHaveLength(1);
    } finally {
      await Promise.all([conn1.close(), conn2.close()]);
    }
  }, 25_000);

  it('4. Same idempotency_key + DIFFERENT payload (sequential & concurrent) -> 409 IDEMPOTENCY_CONFLICT and NEVER returns old invoice', async () => {
    const conn1 = createTestDbConnection();
    const conn2 = createTestDbConnection();

    try {
      const store = await seedStore(
        conn.db,
        'متجر تعارض المفتاح',
        'Conflict Store',
      );
      await initializeStore(conn.db, store.id);
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'owner_cf',
        fullName: 'Owner Cf',
        role: 'owner',
        password: 'Password123!',
      });
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'cashier_cf',
        fullName: 'Cashier Cf',
        role: 'cashier',
        password: 'Password123!',
      });

      const { app: app1 } = createTestApp(conn1.db);
      const { app: app2 } = createTestApp(conn2.db);

      const ownerCookie = (await loginAs(app1, 'owner_cf', 'Password123!'))
        .cookie;
      const cashierCookie = (await loginAs(app1, 'cashier_cf', 'Password123!'))
        .cookie;

      expect(
        (
          await postJson(app1, '/api/shifts/open', cashierCookie, {
            openingCashPiastres: 0,
          })
        ).status,
      ).toBe(201);

      const prodRes = await postJson(app1, '/api/products', ownerCookie, {
        sku: 'CONF-PROD',
        nameAr: 'صنف تعارض',
        slug: 'conf-prod',
        costPricePiastres: 500,
        sellingPricePiastres: 1000,
        initialStock: '20.000',
      });
      const { product } = (await prodRes.json()) as {
        product: ProductManagerDto;
      };

      // Sequential conflict test
      const firstRes = await postJson(app1, '/api/sales', cashierCookie, {
        idempotencyKey: 'seq-conflict-key',
        items: [{ productId: product.id, quantity: '1' }],
        payments: [{ method: 'cash', amountPiastres: 1000 }],
      });
      expect(firstRes.status).toBe(201);

      const seqConflictRes = await postJson(app2, '/api/sales', cashierCookie, {
        idempotencyKey: 'seq-conflict-key',
        items: [{ productId: product.id, quantity: '2' }],
        payments: [{ method: 'cash', amountPiastres: 2000 }],
      });
      expect(seqConflictRes.status).toBe(409);
      const seqConflictBody = (await seqConflictRes.json()) as {
        error: { code: string };
        sale?: unknown;
      };
      expect(seqConflictBody.error.code).toBe('IDEMPOTENCY_CONFLICT');
      expect(seqConflictBody.sale).toBeUndefined();

      // Concurrent conflict test across 2 connections
      const [concRes1, concRes2] = await Promise.all([
        postJson(app1, '/api/sales', cashierCookie, {
          idempotencyKey: 'conc-conflict-key',
          items: [{ productId: product.id, quantity: '1' }],
          payments: [{ method: 'cash', amountPiastres: 1000 }],
        }),
        postJson(app2, '/api/sales', cashierCookie, {
          idempotencyKey: 'conc-conflict-key',
          items: [{ productId: product.id, quantity: '3' }],
          payments: [{ method: 'cash', amountPiastres: 3000 }],
        }),
      ]);

      expect([concRes1.status, concRes2.status].sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      const conflictRes = concRes1.status === 409 ? concRes1 : concRes2;
      const conflictBody = (await conflictRes.json()) as {
        error: { code: string };
        sale?: unknown;
      };
      expect(conflictBody.error.code).toBe('IDEMPOTENCY_CONFLICT');
      expect(conflictBody.sale).toBeUndefined();
    } finally {
      await Promise.all([conn1.close(), conn2.close()]);
    }
  }, 25_000);

  it('5. Gap-free invoice numbers: 10 concurrent createSale calls where 3 fail -> 7 committed sales have contiguous invoiceNumber 1..7', async () => {
    const conn1 = createTestDbConnection();
    const conn2 = createTestDbConnection();

    try {
      const store = await seedStore(
        conn.db,
        'متجر الفواتير المتسلسلة',
        'Seq Store',
      );
      await initializeStore(conn.db, store.id);
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'owner_seq',
        fullName: 'Owner Seq',
        role: 'owner',
        password: 'Password123!',
      });
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'cashier_seq',
        fullName: 'Cashier Seq',
        role: 'cashier',
        password: 'Password123!',
      });

      const { app: app1 } = createTestApp(conn1.db);
      const { app: app2 } = createTestApp(conn2.db);

      const ownerCookie = (await loginAs(app1, 'owner_seq', 'Password123!'))
        .cookie;
      const cashierCookie = (await loginAs(app1, 'cashier_seq', 'Password123!'))
        .cookie;

      expect(
        (
          await postJson(app1, '/api/shifts/open', cashierCookie, {
            openingCashPiastres: 0,
          })
        ).status,
      ).toBe(201);

      const mainProdRes = await postJson(app1, '/api/products', ownerCookie, {
        sku: 'SEQ-MAIN',
        nameAr: 'منتج متسلسل',
        slug: 'seq-main',
        costPricePiastres: 300,
        sellingPricePiastres: 500,
        initialStock: '100.000',
      });
      const mainProd = (
        (await mainProdRes.json()) as { product: ProductManagerDto }
      ).product;

      const zeroStockProdRes = await postJson(
        app1,
        '/api/products',
        ownerCookie,
        {
          sku: 'SEQ-OOS',
          nameAr: 'منتج نفد',
          slug: 'seq-oos',
          costPricePiastres: 300,
          sellingPricePiastres: 500,
          initialStock: '0.000',
        },
      );
      const zeroStockProd = (
        (await zeroStockProdRes.json()) as { product: ProductManagerDto }
      ).product;

      // 7 valid + 3 failing (insufficient payment, discount limit exceeded, insufficient stock)
      const requests: Array<Promise<Response>> = [];
      for (let i = 1; i <= 7; i += 1) {
        const targetApp = i % 2 === 1 ? app1 : app2;
        requests.push(
          postJson(targetApp, '/api/sales', cashierCookie, {
            idempotencyKey: `seq-ok-${i}`,
            items: [{ productId: mainProd.id, quantity: '1' }],
            payments: [{ method: 'cash', amountPiastres: 500 }],
          }),
        );
      }

      // Failure 1: PAYMENT_INSUFFICIENT (400)
      requests.push(
        postJson(app1, '/api/sales', cashierCookie, {
          idempotencyKey: 'seq-fail-pay',
          items: [{ productId: mainProd.id, quantity: '1' }],
          payments: [{ method: 'cash', amountPiastres: 499 }],
        }),
      );
      // Failure 2: DISCOUNT_LIMIT_EXCEEDED (403)
      requests.push(
        postJson(app2, '/api/sales', cashierCookie, {
          idempotencyKey: 'seq-fail-disc',
          items: [
            { productId: mainProd.id, quantity: '1', discountPiastres: 10 },
          ],
          payments: [{ method: 'cash', amountPiastres: 490 }],
        }),
      );
      // Failure 3: INSUFFICIENT_STOCK (409)
      requests.push(
        postJson(app1, '/api/sales', cashierCookie, {
          idempotencyKey: 'seq-fail-oos',
          items: [{ productId: zeroStockProd.id, quantity: '1' }],
          payments: [{ method: 'cash', amountPiastres: 500 }],
        }),
      );

      const responses = await Promise.all(requests);
      const createdResponses = responses.filter((r) => r.status === 201);
      const failedResponses = responses.filter((r) => r.status !== 201);

      expect(createdResponses).toHaveLength(7);
      expect(
        failedResponses.map((r) => r.status).sort((a, b) => a - b),
      ).toEqual([400, 403, 409]);

      const committedSales = await conn.db
        .select()
        .from(sales)
        .where(eq(sales.storeId, store.id))
        .orderBy(asc(sales.invoiceNumber));
      expect(committedSales).toHaveLength(7);
      expect(committedSales.map((s) => Number(s.invoiceNumber))).toEqual([
        1, 2, 3, 4, 5, 6, 7,
      ]);

      const [seqRow] = await conn.db
        .select()
        .from(storeSequences)
        .where(
          and(
            eq(storeSequences.storeId, store.id),
            eq(storeSequences.sequenceType, 'invoice'),
          ),
        );
      expect(seqRow!.lastValue).toBe(7n);
    } finally {
      await Promise.all([conn1.close(), conn2.close()]);
    }
  }, 25_000);

  it('6. Opposite product-order multi-item deadlock test ([A, B] vs [B, A]) -> zero deadlocks across concurrent connections', async () => {
    const conn1 = createTestDbConnection();
    const conn2 = createTestDbConnection();

    try {
      const store = await seedStore(
        conn.db,
        'متجر منع التوقف',
        'Deadlock Store',
      );
      await initializeStore(conn.db, store.id);
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'owner_dl',
        fullName: 'Owner DL',
        role: 'owner',
        password: 'Password123!',
      });
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'cashier_dl1',
        fullName: 'Cashier DL1',
        role: 'cashier',
        password: 'Password123!',
      });
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'cashier_dl2',
        fullName: 'Cashier DL2',
        role: 'cashier',
        password: 'Password123!',
      });

      const { app: app1 } = createTestApp(conn1.db);
      const { app: app2 } = createTestApp(conn2.db);

      const ownerCookie = (await loginAs(app1, 'owner_dl', 'Password123!'))
        .cookie;
      const cashier1Cookie = (
        await loginAs(app1, 'cashier_dl1', 'Password123!')
      ).cookie;
      const cashier2Cookie = (
        await loginAs(app2, 'cashier_dl2', 'Password123!')
      ).cookie;

      expect(
        (
          await postJson(app1, '/api/shifts/open', cashier1Cookie, {
            openingCashPiastres: 0,
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await postJson(app2, '/api/shifts/open', cashier2Cookie, {
            openingCashPiastres: 0,
          })
        ).status,
      ).toBe(201);

      const prodARes = await postJson(app1, '/api/products', ownerCookie, {
        sku: 'DL-A',
        nameAr: 'صنف أ',
        slug: 'dl-a',
        costPricePiastres: 500,
        sellingPricePiastres: 1000,
        initialStock: '50.000',
      });
      const prodBRes = await postJson(app1, '/api/products', ownerCookie, {
        sku: 'DL-B',
        nameAr: 'صنف ب',
        slug: 'dl-b',
        costPricePiastres: 700,
        sellingPricePiastres: 1200,
        initialStock: '50.000',
      });
      const prodA = ((await prodARes.json()) as { product: ProductManagerDto })
        .product;
      const prodB = ((await prodBRes.json()) as { product: ProductManagerDto })
        .product;

      // Fire 4 rounds of opposite-order pairs [A, B] vs [B, A] concurrently on separate DB connections
      const calls: Array<Promise<Response>> = [];
      for (let round = 1; round <= 4; round += 1) {
        calls.push(
          postJson(app1, '/api/sales', cashier1Cookie, {
            idempotencyKey: `dl-ab-${round}`,
            items: [
              { productId: prodA.id, quantity: '2' },
              { productId: prodB.id, quantity: '1' },
            ],
            payments: [{ method: 'cash', amountPiastres: 3200 }],
          }),
        );
        calls.push(
          postJson(app2, '/api/sales', cashier2Cookie, {
            idempotencyKey: `dl-ba-${round}`,
            items: [
              { productId: prodB.id, quantity: '3' },
              { productId: prodA.id, quantity: '1' },
            ],
            payments: [{ method: 'cash', amountPiastres: 4600 }],
          }),
        );
      }

      const settled = await Promise.allSettled(calls);
      for (const item of settled) {
        expect(item.status).toBe('fulfilled');
        if (item.status === 'fulfilled') {
          expect(item.value.status).toBe(201);
        }
      }

      // Prod A deducted 4 * (2 + 1) = 12 -> 38.000
      // Prod B deducted 4 * (1 + 3) = 16 -> 34.000
      const [levelA] = await conn.db
        .select()
        .from(stockLevels)
        .where(eq(stockLevels.productId, prodA.id));
      const [levelB] = await conn.db
        .select()
        .from(stockLevels)
        .where(eq(stockLevels.productId, prodB.id));
      expect(formatMilli(parseQuantityToMilli(levelA!.quantity))).toBe(
        '38.000',
      );
      expect(formatMilli(parseQuantityToMilli(levelB!.quantity))).toBe(
        '34.000',
      );
    } finally {
      await Promise.all([conn1.close(), conn2.close()]);
    }
  }, 25_000);

  it('7. Scale label of type "price" preserves exact lineTotalPiastres === printedPricePiastres (even when non-divisible)', async () => {
    const conn1 = createTestDbConnection();
    const conn2 = createTestDbConnection();

    try {
      const store = await seedStore(
        conn.db,
        'متجر باركود السعر',
        'Price Scale Store',
      );
      await initializeStore(conn.db, store.id);
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'owner_ps',
        fullName: 'Owner PS',
        role: 'owner',
        password: 'Password123!',
      });
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'manager_ps',
        fullName: 'Manager PS',
        role: 'manager',
        password: 'Password123!',
      });

      const { app: app1 } = createTestApp(conn1.db);
      const { app: app2 } = createTestApp(conn2.db);

      const ownerCookie = (await loginAs(app1, 'owner_ps', 'Password123!'))
        .cookie;
      const managerCookie = (await loginAs(app2, 'manager_ps', 'Password123!'))
        .cookie;

      expect(
        (
          await patchJson(
            app1,
            '/api/store/features/weighted_items',
            ownerCookie,
            {
              enabled: true,
            },
          )
        ).status,
      ).toBe(200);

      expect(
        (
          await postJson(app1, '/api/shifts/open', ownerCookie, {
            openingCashPiastres: 0,
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await postJson(app2, '/api/shifts/open', managerCookie, {
            openingCashPiastres: 0,
          })
        ).status,
      ).toBe(201);

      expect(
        (
          await postJson(app1, '/api/scale-configs', ownerCookie, {
            name: 'Price Label 21',
            prefix: '21',
            barcodeLength: 13,
            productCodeLength: 5,
            valueType: 'price',
            valueLength: 5,
            valueDecimals: 2,
            hasCheckDigit: true,
          })
        ).status,
      ).toBe(201);

      // 10000 piastres/kg & printed 3333 piastres -> 0.333 kg (where 0.333 * 10000 = 3330 !== 3333)
      const prodRes = await postJson(app1, '/api/products', ownerCookie, {
        sku: '55001',
        nameAr: 'بسطرمة بلدي',
        slug: 'pastrami-kg',
        soldBy: 'weight',
        unitType: 'kg',
        costPricePiastres: 7500,
        sellingPricePiastres: 10000,
        initialStock: '1.000',
      });
      expect(prodRes.status).toBe(201);
      const { product } = (await prodRes.json()) as {
        product: ProductManagerDto;
      };

      const labelPayload = '215500103333';
      const labelBarcode = `${labelPayload}${computeEan13CheckDigit(labelPayload)}`;

      // Also test concurrent price-label checkouts (2 x 0.333 = 0.666 <= 1.000, both succeed)
      const [res1, res2] = await Promise.all([
        postJson(app1, '/api/sales', ownerCookie, {
          idempotencyKey: 'scale-price-exact-1',
          items: [{ scaleBarcode: labelBarcode }],
          payments: [{ method: 'cash', amountPiastres: 3333 }],
        }),
        postJson(app2, '/api/sales', managerCookie, {
          idempotencyKey: 'scale-price-exact-2',
          items: [{ scaleBarcode: labelBarcode }],
          payments: [{ method: 'cash', amountPiastres: 3333 }],
        }),
      ]);

      expect(res1.status).toBe(201);
      expect(res2.status).toBe(201);

      for (const res of [res1, res2]) {
        const body = (await res.json()) as CreateSaleManagerResponse;
        expect(createSaleManagerResponseSchema.safeParse(body).success).toBe(
          true,
        );
        const item = body.sale.items[0]!;
        expect(item.quantity).toBe('0.333');
        expect(item.unitPricePiastres).toBe(10000);
        // Exact printed price preserved (NOT 3330!)
        expect(item.lineTotalPiastres).toBe(3333);
        expect(body.sale.totalPiastres).toBe(3333);
        // Cost = round_half_up(333 * 7500 / 1000) = 2498; Profit = 3333 - 2498 = 835
        expect(item.lineCostPiastres).toBe(2498);
        expect(item.lineProfitPiastres).toBe(835);
      }

      // Final stock = 1.000 - 0.333 - 0.333 = 0.334
      const [level] = await conn.db
        .select()
        .from(stockLevels)
        .where(eq(stockLevels.productId, product.id));
      expect(formatMilli(parseQuantityToMilli(level!.quantity))).toBe('0.334');
    } finally {
      await Promise.all([conn1.close(), conn2.close()]);
    }
  }, 25_000);
});
