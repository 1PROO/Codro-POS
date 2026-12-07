import {
  and,
  auditLogs,
  desc,
  eq,
  initializeStore,
  stockLevels,
  stockMovements,
  type DbConnection,
} from '@codro/db';
import {
  formatMilli,
  parseQuantityToMilli,
  receiveStockResponseSchema,
  stockMovementDtoSchema,
  type ProductManagerDto,
  type ReceiveStockResponse,
  type StockMovementDto,
} from '@codro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestApp,
  createTestDbConnection,
  loginAs,
  makeBindings,
  seedStore,
  seedUser,
  truncateAllTables,
} from './test-helpers.ts';

describe('stock receiving & multi-connection concurrency API', () => {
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

  it('updates stock_levels, writes stock_movements and audit_logs, enforces RBAC and tenant isolation', async () => {
    const storeA = await seedStore(conn.db, 'متجر أ', 'Store A');
    const storeB = await seedStore(conn.db, 'متجر ب', 'Store B');
    await initializeStore(conn.db, storeA.id);
    await initializeStore(conn.db, storeB.id);

    const managerA = await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'manager_a',
      fullName: 'Manager A',
      role: 'manager',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'cashier_a',
      fullName: 'Cashier A',
      role: 'cashier',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: storeB.id,
      username: 'owner_b',
      fullName: 'Owner B',
      role: 'owner',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);
    const managerCookie = (await loginAs(app, 'manager_a', 'Password123!'))
      .cookie;
    const cashierCookie = (await loginAs(app, 'cashier_a', 'Password123!'))
      .cookie;
    const ownerBCookie = (await loginAs(app, 'owner_b', 'Password123!')).cookie;

    // Create product with initialStock = 5.000
    const createRes = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sku: 'RICE-1KG',
          nameAr: 'أرز مصري ١ كجم',
          slug: 'egyptian-rice-1kg',
          costPricePiastres: 2800,
          sellingPricePiastres: 3500,
          initialStock: '5.000',
        }),
      },
      makeBindings(),
    );
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      product: ProductManagerDto;
    };
    const productId = createdBody.product.id;

    // Cashier gets 403 on POST /api/stock/receive and GET /api/stock/movements
    const cashierReceiveRes = await app.request(
      '/api/stock/receive',
      {
        method: 'POST',
        headers: {
          Cookie: cashierCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          productId,
          quantity: '10.000',
        }),
      },
      makeBindings(),
    );
    expect(cashierReceiveRes.status).toBe(403);

    const cashierMovementsRes = await app.request(
      '/api/stock/movements',
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(cashierMovementsRes.status).toBe(403);

    // Cross-store receive -> 404 PRODUCT_NOT_FOUND
    const foreignReceiveRes = await app.request(
      '/api/stock/receive',
      {
        method: 'POST',
        headers: {
          Cookie: ownerBCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          productId,
          quantity: '10.000',
        }),
      },
      makeBindings(),
    );
    expect(foreignReceiveRes.status).toBe(404);
    expect(
      ((await foreignReceiveRes.json()) as { error: { code: string } }).error
        .code,
    ).toBe('PRODUCT_NOT_FOUND');

    // Valid stock-in receive
    const receiveRes = await app.request(
      '/api/stock/receive',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          productId,
          quantity: '15.500',
          unitCostPiastres: 2900,
          reason: 'شحنة المورد الصباحية',
          reference: 'PO-2026-001',
        }),
      },
      makeBindings(),
    );
    expect(receiveRes.status).toBe(200);
    const receiveBody = (await receiveRes.json()) as ReceiveStockResponse;
    expect(receiveStockResponseSchema.safeParse(receiveBody).success).toBe(
      true,
    );
    expect(receiveBody.quantity).toBe('20.500');
    expect(receiveBody.movement.movementType).toBe('purchase');
    expect(receiveBody.movement.quantityBefore).toBe('5.000');
    expect(receiveBody.movement.quantityDelta).toBe('15.500');
    expect(receiveBody.movement.quantityAfter).toBe('20.500');
    expect(receiveBody.movement.unitCostPiastres).toBe(2900);
    expect(receiveBody.movement.createdBy).toBe(managerA.id);

    // Check stock_levels in DB
    const [level] = await conn.db
      .select()
      .from(stockLevels)
      .where(
        and(
          eq(stockLevels.storeId, storeA.id),
          eq(stockLevels.productId, productId),
        ),
      );
    expect(formatMilli(parseQuantityToMilli(level!.quantity))).toBe('20.500');

    // Check audit_logs
    const logs = await conn.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.storeId, storeA.id),
          eq(auditLogs.action, 'stock.received'),
        ),
      )
      .orderBy(desc(auditLogs.createdAt));
    expect(logs).toHaveLength(1);
    expect(logs[0]?.metadata).toMatchObject({
      quantityBefore: '5.000',
      quantityDelta: '15.500',
      quantityAfter: '20.500',
      reference: 'PO-2026-001',
    });

    // GET /api/stock/movements returns newest first
    const movementsRes = await app.request(
      `/api/stock/movements?productId=${productId}&limit=10`,
      { headers: { Cookie: managerCookie } },
      makeBindings(),
    );
    expect(movementsRes.status).toBe(200);
    const movementsBody = (await movementsRes.json()) as {
      movements: StockMovementDto[];
    };
    expect(movementsBody.movements).toHaveLength(2);
    for (const m of movementsBody.movements) {
      expect(stockMovementDtoSchema.safeParse(m).success).toBe(true);
    }
    expect(movementsBody.movements[0]?.movementType).toBe('purchase');
    expect(movementsBody.movements[1]?.movementType).toBe('adjustment');

    // Store B sees 0 movements for Store A product
    const foreignMovementsRes = await app.request(
      `/api/stock/movements?productId=${productId}`,
      { headers: { Cookie: ownerBCookie } },
      makeBindings(),
    );
    expect(foreignMovementsRes.status).toBe(200);
    const foreignMovementsBody = (await foreignMovementsRes.json()) as {
      movements: StockMovementDto[];
    };
    expect(foreignMovementsBody.movements).toHaveLength(0);
  }, 25_000);

  it('adds both quantities with zero lost updates under concurrent multi-connection POST /api/stock/receive', async () => {
    const conn1 = createTestDbConnection();
    const conn2 = createTestDbConnection();

    try {
      const store = await seedStore(
        conn.db,
        'متجر التزامن',
        'Concurrency Store',
      );
      await initializeStore(conn.db, store.id);

      await seedUser(conn.db, {
        storeId: store.id,
        username: 'owner_c',
        fullName: 'Owner C',
        role: 'owner',
        password: 'Password123!',
      });
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'manager_c',
        fullName: 'Manager C',
        role: 'manager',
        password: 'Password123!',
      });

      const { app: app1 } = createTestApp(conn1.db);
      const { app: app2 } = createTestApp(conn2.db);

      const ownerCookie = (await loginAs(app1, 'owner_c', 'Password123!'))
        .cookie;
      const managerCookie = (await loginAs(app2, 'manager_c', 'Password123!'))
        .cookie;

      // Enable weighted_items so we can test fractional kg concurrency too
      const enableRes = await app1.request(
        '/api/store/features/weighted_items',
        {
          method: 'PATCH',
          headers: {
            Cookie: ownerCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ enabled: true }),
        },
        makeBindings(),
      );
      expect(enableRes.status).toBe(200);

      const prodRes = await app1.request(
        '/api/products',
        {
          method: 'POST',
          headers: {
            Cookie: ownerCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sku: '20001',
            nameAr: 'زيتون أسود',
            slug: 'black-olives',
            soldBy: 'weight',
            unitType: 'kg',
            costPricePiastres: 10000,
            sellingPricePiastres: 14000,
            initialStock: '10.000',
          }),
        },
        makeBindings(),
      );
      expect(prodRes.status).toBe(201);
      const { product } = (await prodRes.json()) as {
        product: ProductManagerDto;
      };

      // Fire two concurrent stock-receive requests on independent DB connections
      const [resA, resB] = await Promise.all([
        app1.request(
          '/api/stock/receive',
          {
            method: 'POST',
            headers: {
              Cookie: ownerCookie,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              productId: product.id,
              quantity: '12.500',
              reason: 'Receiving A',
            }),
          },
          makeBindings(),
        ),
        app2.request(
          '/api/stock/receive',
          {
            method: 'POST',
            headers: {
              Cookie: managerCookie,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              productId: product.id,
              quantity: '7.250',
              reason: 'Receiving B',
            }),
          },
          makeBindings(),
        ),
      ]);

      expect(resA.status).toBe(200);
      expect(resB.status).toBe(200);

      const [level] = await conn.db
        .select()
        .from(stockLevels)
        .where(
          and(
            eq(stockLevels.storeId, store.id),
            eq(stockLevels.productId, product.id),
          ),
        );
      expect(formatMilli(parseQuantityToMilli(level!.quantity))).toBe('29.750');

      const purchaseMovements = await conn.db
        .select()
        .from(stockMovements)
        .where(
          and(
            eq(stockMovements.storeId, store.id),
            eq(stockMovements.productId, product.id),
            eq(stockMovements.movementType, 'purchase'),
          ),
        );
      expect(purchaseMovements).toHaveLength(2);

      const sumDeltas = purchaseMovements.reduce(
        (acc, m) => acc + parseQuantityToMilli(m.quantityDelta),
        0n,
      );
      expect(formatMilli(sumDeltas)).toBe('19.750');

      const afterValues = purchaseMovements.map((m) =>
        formatMilli(parseQuantityToMilli(m.quantityAfter)),
      );
      expect(afterValues).toContain('29.750');
    } finally {
      await Promise.all([conn1.close(), conn2.close()]);
    }
  }, 25_000);
});
