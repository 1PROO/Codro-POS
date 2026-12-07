import {
  and,
  asc,
  auditLogs,
  desc,
  eq,
  initializeStore,
  products,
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

function parseSignedQuantityToMilli(value: string): bigint {
  if (value.startsWith('-')) {
    return -parseQuantityToMilli(value.slice(1));
  }
  return parseQuantityToMilli(value);
}

/**
 * Independent reference implementation of half-up weighted-average cost in exact
 * integer piastres (used in tests to verify the production implementation).
 */
function independentWac(
  oldQtyMilli: bigint,
  oldCostPiastres: bigint,
  recvQtyMilli: bigint,
  recvCostPiastres: bigint,
): bigint {
  if (oldQtyMilli <= 0n) {
    return recvCostPiastres;
  }
  const numerator =
    oldQtyMilli * oldCostPiastres + recvQtyMilli * recvCostPiastres;
  const denominator = oldQtyMilli + recvQtyMilli;
  return (numerator * 2n + denominator) / (2n * denominator);
}

function assertNoCostOrProfitKeys(value: unknown, path = 'root'): void {
  if (Array.isArray(value)) {
    value.forEach((item, idx) =>
      assertNoCostOrProfitKeys(item, `${path}[${idx}]`),
    );
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      const lower = key.toLowerCase();
      expect(
        lower.includes('cost') || lower.includes('profit'),
        `Unexpected sensitive key "${key}" at ${path}`,
      ).toBe(false);
      assertNoCostOrProfitKeys(child, `${path}.${key}`);
    }
  }
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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
    // (5000 * 2800 + 15500 * 2900) / (5000 + 15500) = 58950000 / 20500 = 2875.609... -> 2876
    expect(receiveBody.quantity).toBe('20.500');
    expect(receiveBody.previousCostPricePiastres).toBe(2800);
    expect(receiveBody.newCostPricePiastres).toBe(2876);
    expect(receiveBody.movement.movementType).toBe('purchase');
    expect(receiveBody.movement.quantityBefore).toBe('5.000');
    expect(receiveBody.movement.quantityDelta).toBe('15.500');
    expect(receiveBody.movement.quantityAfter).toBe('20.500');
    expect(receiveBody.movement.unitCostPiastres).toBe(2900);
    expect(receiveBody.movement.createdBy).toBe(managerA.id);

    // Check stock_levels and products.cost_price_piastres in DB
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

    const [updatedProductRow] = await conn.db
      .select()
      .from(products)
      .where(and(eq(products.storeId, storeA.id), eq(products.id, productId)));
    expect(updatedProductRow!.costPricePiastres).toBe(2876n);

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
      unitCostPiastres: 2900,
      previousCostPricePiastres: 2800,
      newCostPricePiastres: 2876,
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

  it('sets new_cost = recv_cost when old_qty <= 0 (zero or negative stock) and keeps cost unchanged when unitCostPiastres is omitted', async () => {
    const store = await seedStore(
      conn.db,
      'متجر التكلفة المرجحة',
      'WAC Edge Store',
    );
    await initializeStore(conn.db, store.id);
    const owner = await seedUser(conn.db, {
      storeId: store.id,
      username: 'owner_edge',
      fullName: 'Owner Edge',
      role: 'owner',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);
    const ownerCookie = (await loginAs(app, 'owner_edge', 'Password123!'))
      .cookie;

    // Enable allowNegativeStock so negative stock edge case reflects valid store config
    const settingsRes = await app.request(
      '/api/store/settings',
      {
        method: 'PATCH',
        headers: {
          Cookie: ownerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ allowNegativeStock: true }),
      },
      makeBindings(),
    );
    expect(settingsRes.status).toBe(200);

    // 1. old_qty = 0.000 -> new_cost = recv_cost
    const zeroProdRes = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: ownerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sku: 'EDGE-ZERO',
          nameAr: 'صنف رصيد صفر',
          slug: 'edge-zero',
          costPricePiastres: 2500,
          sellingPricePiastres: 3500,
          initialStock: '0.000',
        }),
      },
      makeBindings(),
    );
    expect(zeroProdRes.status).toBe(201);
    const { product: zeroProd } = (await zeroProdRes.json()) as {
      product: ProductManagerDto;
    };

    const recvZeroRes = await app.request(
      '/api/stock/receive',
      {
        method: 'POST',
        headers: {
          Cookie: ownerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          productId: zeroProd.id,
          quantity: '10.000',
          unitCostPiastres: 3100,
        }),
      },
      makeBindings(),
    );
    expect(recvZeroRes.status).toBe(200);
    const recvZeroBody = (await recvZeroRes.json()) as ReceiveStockResponse;
    expect(recvZeroBody.previousCostPricePiastres).toBe(2500);
    expect(recvZeroBody.newCostPricePiastres).toBe(3100);
    expect(recvZeroBody.movement.unitCostPiastres).toBe(3100);

    // 2. Omitting unitCostPiastres keeps cost unchanged
    const recvOmitRes = await app.request(
      '/api/stock/receive',
      {
        method: 'POST',
        headers: {
          Cookie: ownerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          productId: zeroProd.id,
          quantity: '4.000',
        }),
      },
      makeBindings(),
    );
    expect(recvOmitRes.status).toBe(200);
    const recvOmitBody = (await recvOmitRes.json()) as ReceiveStockResponse;
    expect(recvOmitBody.quantity).toBe('14.000');
    expect(recvOmitBody.previousCostPricePiastres).toBe(3100);
    expect(recvOmitBody.newCostPricePiastres).toBe(3100);
    expect(recvOmitBody.movement.unitCostPiastres).toBe(3100);

    const [zeroProdRow] = await conn.db
      .select()
      .from(products)
      .where(and(eq(products.storeId, store.id), eq(products.id, zeroProd.id)));
    expect(zeroProdRow!.costPricePiastres).toBe(3100n);

    // 3. old_qty < 0 (e.g. -2.000 when allow_negative_stock = true) -> new_cost = recv_cost
    const negProdRes = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: ownerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sku: 'EDGE-NEG',
          nameAr: 'صنف رصيد سالب',
          slug: 'edge-neg',
          costPricePiastres: 4000,
          sellingPricePiastres: 5500,
          initialStock: '0.000',
        }),
      },
      makeBindings(),
    );
    expect(negProdRes.status).toBe(201);
    const { product: negProd } = (await negProdRes.json()) as {
      product: ProductManagerDto;
    };

    // Record prior negative sale movement and update stock_levels to -2.000
    await conn.db.transaction(async (tx) => {
      await tx
        .update(stockLevels)
        .set({ quantity: '-2.000', updatedAt: new Date() })
        .where(
          and(
            eq(stockLevels.storeId, store.id),
            eq(stockLevels.productId, negProd.id),
          ),
        );
      await tx.insert(stockMovements).values({
        storeId: store.id,
        productId: negProd.id,
        movementType: 'sale',
        quantityDelta: '-2.000',
        quantityBefore: '0.000',
        quantityAfter: '-2.000',
        unitCostPiastres: 4000n,
        referenceType: 'test_negative_stock',
        referenceId: negProd.id,
        reason: 'Simulated negative sale with allowNegativeStock=true',
        createdBy: owner.id,
      });
    });

    const recvNegRes = await app.request(
      '/api/stock/receive',
      {
        method: 'POST',
        headers: {
          Cookie: ownerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          productId: negProd.id,
          quantity: '5.000',
          unitCostPiastres: 4600,
        }),
      },
      makeBindings(),
    );
    expect(recvNegRes.status).toBe(200);
    const recvNegBody = (await recvNegRes.json()) as ReceiveStockResponse;
    expect(recvNegBody.quantity).toBe('3.000');
    expect(recvNegBody.previousCostPricePiastres).toBe(4000);
    expect(recvNegBody.newCostPricePiastres).toBe(4600);
    expect(recvNegBody.movement.quantityBefore).toBe('-2.000');
    expect(recvNegBody.movement.quantityAfter).toBe('3.000');
    expect(recvNegBody.movement.unitCostPiastres).toBe(4600);

    const [negProdRow] = await conn.db
      .select()
      .from(products)
      .where(and(eq(products.storeId, store.id), eq(products.id, negProd.id)));
    expect(negProdRow!.costPricePiastres).toBe(4600n);
  }, 25_000);

  it('serializes concurrent multi-connection POST /api/stock/receive with different unitCostPiastres and matches sequential weighted-average cost', async () => {
    const conn1 = createTestDbConnection();
    const conn2 = createTestDbConnection();

    try {
      const store = await seedStore(
        conn.db,
        'متجر تزامن التكلفة',
        'Concurrent WAC Store',
      );
      await initializeStore(conn.db, store.id);

      await seedUser(conn.db, {
        storeId: store.id,
        username: 'owner_cwac',
        fullName: 'Owner CWAC',
        role: 'owner',
        password: 'Password123!',
      });
      await seedUser(conn.db, {
        storeId: store.id,
        username: 'manager_cwac',
        fullName: 'Manager CWAC',
        role: 'manager',
        password: 'Password123!',
      });

      const { app: app1 } = createTestApp(conn1.db);
      const { app: app2 } = createTestApp(conn2.db);

      const ownerCookie = (await loginAs(app1, 'owner_cwac', 'Password123!'))
        .cookie;
      const managerCookie = (
        await loginAs(app2, 'manager_cwac', 'Password123!')
      ).cookie;

      await app1.request(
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

      const prodRes = await app1.request(
        '/api/products',
        {
          method: 'POST',
          headers: {
            Cookie: ownerCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sku: '20002',
            nameAr: 'جبنة رومي قديمة',
            slug: 'aged-roumy-concurrent',
            soldBy: 'weight',
            unitType: 'kg',
            costPricePiastres: 10000,
            sellingPricePiastres: 18000,
            initialStock: '10.000',
          }),
        },
        makeBindings(),
      );
      expect(prodRes.status).toBe(201);
      const { product } = (await prodRes.json()) as {
        product: ProductManagerDto;
      };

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
              unitCostPiastres: 12000,
              reason: 'Concurrent A',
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
              unitCostPiastres: 15000,
              reason: 'Concurrent B',
            }),
          },
          makeBindings(),
        ),
      ]);

      expect(resA.status).toBe(200);
      expect(resB.status).toBe(200);

      const bodyA = (await resA.json()) as ReceiveStockResponse;
      const bodyB = (await resB.json()) as ReceiveStockResponse;
      expect(receiveStockResponseSchema.safeParse(bodyA).success).toBe(true);
      expect(receiveStockResponseSchema.safeParse(bodyB).success).toBe(true);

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

      // Reconstruct the committed lock-serialized order via the contiguous quantityBefore -> quantityAfter chain
      const firstMovement = purchaseMovements.find(
        (m) => parseSignedQuantityToMilli(m.quantityBefore) === 10_000n,
      );
      expect(firstMovement).toBeDefined();
      const firstAfterMilli = parseSignedQuantityToMilli(
        firstMovement!.quantityAfter,
      );
      const secondMovement = purchaseMovements.find(
        (m) => parseSignedQuantityToMilli(m.quantityBefore) === firstAfterMilli,
      );
      expect(secondMovement).toBeDefined();
      expect(
        formatMilli(parseSignedQuantityToMilli(secondMovement!.quantityAfter)),
      ).toBe('29.750');

      const costAfterFirst = independentWac(
        10_000n,
        10_000n,
        parseQuantityToMilli(firstMovement!.quantityDelta),
        firstMovement!.unitCostPiastres!,
      );
      const costAfterSecond = independentWac(
        firstAfterMilli,
        costAfterFirst,
        parseQuantityToMilli(secondMovement!.quantityDelta),
        secondMovement!.unitCostPiastres!,
      );

      const responseByMovementId = new Map<string, ReceiveStockResponse>([
        [bodyA.movement.id, bodyA],
        [bodyB.movement.id, bodyB],
      ]);
      const firstResp = responseByMovementId.get(firstMovement!.id)!;
      const secondResp = responseByMovementId.get(secondMovement!.id)!;

      expect(firstResp.previousCostPricePiastres).toBe(10000);
      expect(firstResp.newCostPricePiastres).toBe(Number(costAfterFirst));
      expect(secondResp.previousCostPricePiastres).toBe(Number(costAfterFirst));
      expect(secondResp.newCostPricePiastres).toBe(Number(costAfterSecond));

      const [finalProduct] = await conn.db
        .select()
        .from(products)
        .where(
          and(eq(products.storeId, store.id), eq(products.id, product.id)),
        );
      expect(finalProduct!.costPricePiastres).toBe(costAfterSecond);
    } finally {
      await Promise.all([conn1.close(), conn2.close()]);
    }
  }, 25_000);

  it('satisfies hand-calculated golden scenario with step-by-step weighted-average arithmetic and all Phase 3 invariants', async () => {
    const store = await seedStore(conn.db, 'متجر الذهبي', 'Golden Store');
    await initializeStore(conn.db, store.id);
    await seedUser(conn.db, {
      storeId: store.id,
      username: 'owner_gold',
      fullName: 'Owner Golden',
      role: 'owner',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: store.id,
      username: 'cashier_gold',
      fullName: 'Cashier Golden',
      role: 'cashier',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);
    const ownerCookie = (await loginAs(app, 'owner_gold', 'Password123!'))
      .cookie;
    const cashierCookie = (await loginAs(app, 'cashier_gold', 'Password123!'))
      .cookie;

    await app.request(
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

    const primaryBarcode = '6221000000777';
    const prodRes = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: ownerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sku: 'CHEESE-KG',
          nameAr: 'جبنة شيدر مستوردة',
          slug: 'imported-cheddar-kg',
          soldBy: 'weight',
          unitType: 'kg',
          costPricePiastres: 24000,
          sellingPricePiastres: 32000,
          primaryBarcode,
          initialStock: '0.000',
        }),
      },
      makeBindings(),
    );
    expect(prodRes.status).toBe(201);
    const { product } = (await prodRes.json()) as {
      product: ProductManagerDto;
    };

    /*
     * Hand-calculated golden scenario for CHEESE-KG (opening stock = 0.000, initial cost = 24000):
     *
     * Step 1: Receive 1.250 kg @ 25000 piastres
     *   old_qty = 0n <= 0 -> new_cost = recv_cost = 25000 piastres
     *   new_qty = 1.250 kg (1250n)
     *
     * Step 2: Receive 0.335 kg @ 27000 piastres
     *   numerator = 1250 * 25000 + 335 * 27000 = 31_250_000 + 9_045_000 = 40_295_000
     *   denominator = 1250 + 335 = 1585
     *   40_295_000 / 1585 = 25422 remainder 1130 (1130/1585 = 0.7129... > 0.5) -> rounds up to 25423
     *   new_qty = 1.585 kg (1585n)
     *
     * Step 3: Receive 2.415 kg with unitCostPiastres omitted
     *   cost stays 25423; movement.unitCostPiastres = 25423
     *   new_qty = 4.000 kg (4000n)
     *
     * Step 4: Receive 4.000 kg @ 25424 piastres (exact .5 tie)
     *   numerator = 4000 * 25423 + 4000 * 25424 = 203_388_000
     *   denominator = 8000
     *   203_388_000 / 8000 = 25423.5 -> exact .5 tie rounds half-up to 25424
     *   new_qty = 8.000 kg (8000n)
     *
     * Step 5: Receive 0.500 kg @ 25410 piastres (< 0.5 fraction)
     *   numerator = 8000 * 25424 + 500 * 25410 = 203_392_000 + 12_705_000 = 216_097_000
     *   denominator = 8500
     *   216_097_000 / 8500 = 25423 remainder 1500 (1500/8500 = 0.176... < 0.5) -> rounds down to 25423
     *   new_qty = 8.500 kg (8500n)
     */
    const goldenSteps: Array<{
      quantity: string;
      unitCostPiastres?: number;
      expectedBefore: string;
      expectedAfter: string;
      expectedPrevCost: number;
      expectedNewCost: number;
      expectedMovementCost: number;
    }> = [
      {
        quantity: '1.250',
        unitCostPiastres: 25000,
        expectedBefore: '0.000',
        expectedAfter: '1.250',
        expectedPrevCost: 24000,
        expectedNewCost: 25000,
        expectedMovementCost: 25000,
      },
      {
        quantity: '0.335',
        unitCostPiastres: 27000,
        expectedBefore: '1.250',
        expectedAfter: '1.585',
        expectedPrevCost: 25000,
        expectedNewCost: 25423,
        expectedMovementCost: 27000,
      },
      {
        quantity: '2.415',
        expectedBefore: '1.585',
        expectedAfter: '4.000',
        expectedPrevCost: 25423,
        expectedNewCost: 25423,
        expectedMovementCost: 25423,
      },
      {
        quantity: '4.000',
        unitCostPiastres: 25424,
        expectedBefore: '4.000',
        expectedAfter: '8.000',
        expectedPrevCost: 25423,
        expectedNewCost: 25424,
        expectedMovementCost: 25424,
      },
      {
        quantity: '0.500',
        unitCostPiastres: 25410,
        expectedBefore: '8.000',
        expectedAfter: '8.500',
        expectedPrevCost: 25424,
        expectedNewCost: 25423,
        expectedMovementCost: 25410,
      },
    ];

    for (const step of goldenSteps) {
      const res = await app.request(
        '/api/stock/receive',
        {
          method: 'POST',
          headers: {
            Cookie: ownerCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            productId: product.id,
            quantity: step.quantity,
            ...(step.unitCostPiastres !== undefined
              ? { unitCostPiastres: step.unitCostPiastres }
              : {}),
          }),
        },
        makeBindings(),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as ReceiveStockResponse;
      expect(receiveStockResponseSchema.safeParse(body).success).toBe(true);
      expect(body.quantity).toBe(step.expectedAfter);
      expect(body.previousCostPricePiastres).toBe(step.expectedPrevCost);
      expect(body.newCostPricePiastres).toBe(step.expectedNewCost);
      expect(body.movement.quantityBefore).toBe(step.expectedBefore);
      expect(body.movement.quantityAfter).toBe(step.expectedAfter);
      expect(body.movement.unitCostPiastres).toBe(step.expectedMovementCost);
    }

    // Invariant 1: stock_levels.quantity === opening_stock + sum(stock_movements.quantity_delta)
    const [level] = await conn.db
      .select()
      .from(stockLevels)
      .where(
        and(
          eq(stockLevels.storeId, store.id),
          eq(stockLevels.productId, product.id),
        ),
      );
    const levelMilli = parseSignedQuantityToMilli(level!.quantity);
    expect(formatMilli(levelMilli)).toBe('8.500');

    const movements = await conn.db
      .select()
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.storeId, store.id),
          eq(stockMovements.productId, product.id),
        ),
      )
      .orderBy(asc(stockMovements.createdAt));
    expect(movements).toHaveLength(5);

    const sumDeltas = movements.reduce(
      (acc, m) => acc + parseSignedQuantityToMilli(m.quantityDelta),
      0n,
    );
    expect(levelMilli).toBe(0n + sumDeltas);

    // Invariant 2 & 3: contiguous chain + independent WAC recomputation
    let runningCost = 24000n;
    for (let i = 0; i < movements.length; i++) {
      const m = movements[i]!;
      const before = parseSignedQuantityToMilli(m.quantityBefore);
      const delta = parseSignedQuantityToMilli(m.quantityDelta);
      const after = parseSignedQuantityToMilli(m.quantityAfter);
      if (i === 0) {
        expect(before).toBe(0n);
      } else {
        expect(before).toBe(
          parseSignedQuantityToMilli(movements[i - 1]!.quantityAfter),
        );
      }
      expect(after).toBe(before + delta);
      runningCost = independentWac(
        before,
        runningCost,
        delta,
        m.unitCostPiastres!,
      );
    }
    const [dbProd] = await conn.db
      .select()
      .from(products)
      .where(and(eq(products.storeId, store.id), eq(products.id, product.id)));
    expect(dbProd!.costPricePiastres).toBe(25423n);
    expect(dbProd!.costPricePiastres).toBe(runningCost);

    // Invariant 4: cashier responses contain zero cost* or *profit* keys recursively
    const cashierListRes = await app.request(
      '/api/products',
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(cashierListRes.status).toBe(200);
    assertNoCostOrProfitKeys(await cashierListRes.json(), 'GET /api/products');

    const cashierGetRes = await app.request(
      `/api/products/${product.id}`,
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(cashierGetRes.status).toBe(200);
    assertNoCostOrProfitKeys(
      await cashierGetRes.json(),
      `GET /api/products/${product.id}`,
    );

    const cashierLookupRes = await app.request(
      `/api/products/lookup/${primaryBarcode}`,
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(cashierLookupRes.status).toBe(200);
    assertNoCostOrProfitKeys(
      await cashierLookupRes.json(),
      `GET /api/products/lookup/${primaryBarcode}`,
    );
  }, 25_000);

  it('satisfies deterministic seeded stock-receiving simulator invariants and recursive cashier cost hiding', async () => {
    const store = await seedStore(conn.db, 'متجر المحاكاة', 'Simulator Store');
    await initializeStore(conn.db, store.id);
    await seedUser(conn.db, {
      storeId: store.id,
      username: 'owner_sim',
      fullName: 'Owner Sim',
      role: 'owner',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: store.id,
      username: 'cashier_sim',
      fullName: 'Cashier Sim',
      role: 'cashier',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);
    const ownerCookie = (await loginAs(app, 'owner_sim', 'Password123!'))
      .cookie;
    const cashierCookie = (await loginAs(app, 'cashier_sim', 'Password123!'))
      .cookie;

    await app.request(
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

    const seedSpecs = [
      {
        sku: 'SIM-UNIT-0',
        nameAr: 'منتج محاكاة ١',
        slug: 'sim-unit-0',
        soldBy: 'unit' as const,
        unitType: 'piece' as const,
        costPricePiastres: 1500,
        sellingPricePiastres: 2200,
        initialStock: '0.000',
        barcode: '6222000000011',
      },
      {
        sku: 'SIM-UNIT-5',
        nameAr: 'منتج محاكاة ٢',
        slug: 'sim-unit-5',
        soldBy: 'unit' as const,
        unitType: 'piece' as const,
        costPricePiastres: 3200,
        sellingPricePiastres: 4500,
        initialStock: '5.000',
        barcode: '6222000000022',
      },
      {
        sku: 'SIM-WT-0',
        nameAr: 'منتج محاكاة وزن ١',
        slug: 'sim-wt-0',
        soldBy: 'weight' as const,
        unitType: 'kg' as const,
        costPricePiastres: 18000,
        sellingPricePiastres: 24000,
        initialStock: '0.000',
        barcode: '6222000000033',
      },
      {
        sku: 'SIM-WT-1250',
        nameAr: 'منتج محاكاة وزن ٢',
        slug: 'sim-wt-1250',
        soldBy: 'weight' as const,
        unitType: 'kg' as const,
        costPricePiastres: 9500,
        sellingPricePiastres: 13000,
        initialStock: '1.250',
        barcode: '6222000000044',
      },
    ];

    const createdProducts: Array<{
      id: string;
      soldBy: 'unit' | 'weight';
      openingMilli: bigint;
      initialCost: bigint;
      barcode: string;
      committedMovementIds: string[];
    }> = [];

    for (const spec of seedSpecs) {
      const res = await app.request(
        '/api/products',
        {
          method: 'POST',
          headers: {
            Cookie: ownerCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sku: spec.sku,
            nameAr: spec.nameAr,
            slug: spec.slug,
            soldBy: spec.soldBy,
            unitType: spec.unitType,
            costPricePiastres: spec.costPricePiastres,
            sellingPricePiastres: spec.sellingPricePiastres,
            initialStock: spec.initialStock,
            primaryBarcode: spec.barcode,
          }),
        },
        makeBindings(),
      );
      expect(res.status).toBe(201);
      const { product } = (await res.json()) as { product: ProductManagerDto };
      createdProducts.push({
        id: product.id,
        soldBy: spec.soldBy,
        openingMilli: parseQuantityToMilli(spec.initialStock),
        initialCost: BigInt(spec.costPricePiastres),
        barcode: spec.barcode,
        committedMovementIds: [],
      });
    }

    const rng = createMulberry32(20260403);
    const TOTAL_OPS = 24;
    for (let step = 0; step < TOTAL_OPS; step++) {
      const target =
        createdProducts[Math.floor(rng() * createdProducts.length)]!;
      const qtyMilli =
        target.soldBy === 'unit'
          ? BigInt(1 + Math.floor(rng() * 15)) * 1000n
          : BigInt(125 + Math.floor(rng() * 4875));
      const omitCost = rng() < 0.2;
      const unitCostPiastres = omitCost
        ? undefined
        : rng() < 0.08
          ? 0
          : 500 + Math.floor(rng() * 30000);

      const res = await app.request(
        '/api/stock/receive',
        {
          method: 'POST',
          headers: {
            Cookie: ownerCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            productId: target.id,
            quantity: formatMilli(qtyMilli),
            ...(unitCostPiastres !== undefined ? { unitCostPiastres } : {}),
            reference: `SIM-${step + 1}`,
          }),
        },
        makeBindings(),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as ReceiveStockResponse;
      expect(receiveStockResponseSchema.safeParse(body).success).toBe(true);
      target.committedMovementIds.push(body.movement.id);
    }

    // Verify invariants 1, 2, 3 per product
    for (const prod of createdProducts) {
      const [level] = await conn.db
        .select()
        .from(stockLevels)
        .where(
          and(
            eq(stockLevels.storeId, store.id),
            eq(stockLevels.productId, prod.id),
          ),
        );
      const levelMilli = parseSignedQuantityToMilli(level!.quantity);

      const dbMovements = await conn.db
        .select()
        .from(stockMovements)
        .where(
          and(
            eq(stockMovements.storeId, store.id),
            eq(stockMovements.productId, prod.id),
          ),
        )
        .orderBy(asc(stockMovements.createdAt));

      const expectedCount =
        prod.committedMovementIds.length + (prod.openingMilli > 0n ? 1 : 0);
      expect(dbMovements).toHaveLength(expectedCount);
      expect(
        new Set(
          dbMovements
            .filter((m) => m.referenceType !== 'initial_stock')
            .map((m) => m.id),
        ),
      ).toEqual(new Set(prod.committedMovementIds));

      // Verify Invariant 1: stock_levels.quantity === opening_stock + sum(purchase_deltas) === 0 + sum(all_deltas)
      const totalDelta = dbMovements.reduce(
        (acc, m) => acc + parseSignedQuantityToMilli(m.quantityDelta),
        0n,
      );
      const purchaseDelta = dbMovements
        .filter((m) => m.movementType === 'purchase')
        .reduce(
          (acc, m) => acc + parseSignedQuantityToMilli(m.quantityDelta),
          0n,
        );
      expect(levelMilli).toBe(totalDelta);
      expect(levelMilli).toBe(prod.openingMilli + purchaseDelta);

      // Reconstruct strictly contiguous chain starting at 0.000
      const ordered = [...dbMovements].sort((a, b) => {
        if (a.referenceType === 'initial_stock') return -1;
        if (b.referenceType === 'initial_stock') return 1;
        return (
          prod.committedMovementIds.indexOf(a.id) -
          prod.committedMovementIds.indexOf(b.id)
        );
      });

      // Verify Invariant 2 & 3
      let runningCost = prod.initialCost;
      for (let i = 0; i < ordered.length; i++) {
        const m = ordered[i]!;
        const before = parseSignedQuantityToMilli(m.quantityBefore);
        const delta = parseSignedQuantityToMilli(m.quantityDelta);
        const after = parseSignedQuantityToMilli(m.quantityAfter);
        if (i === 0) {
          expect(before).toBe(0n);
        } else {
          expect(before).toBe(
            parseSignedQuantityToMilli(ordered[i - 1]!.quantityAfter),
          );
        }
        expect(after).toBe(before + delta);

        if (m.referenceType !== 'initial_stock') {
          runningCost = independentWac(
            before,
            runningCost,
            delta,
            m.unitCostPiastres!,
          );
        }
      }

      const [dbProd] = await conn.db
        .select()
        .from(products)
        .where(and(eq(products.storeId, store.id), eq(products.id, prod.id)));
      expect(dbProd!.costPricePiastres).toBe(runningCost);

      // Verify Invariant 4: cashier GET /api/products/:id & lookup/:barcode
      const cashierGetRes = await app.request(
        `/api/products/${prod.id}`,
        { headers: { Cookie: cashierCookie } },
        makeBindings(),
      );
      expect(cashierGetRes.status).toBe(200);
      assertNoCostOrProfitKeys(
        await cashierGetRes.json(),
        `GET /api/products/${prod.id}`,
      );

      const cashierLookupRes = await app.request(
        `/api/products/lookup/${prod.barcode}`,
        { headers: { Cookie: cashierCookie } },
        makeBindings(),
      );
      expect(cashierLookupRes.status).toBe(200);
      assertNoCostOrProfitKeys(
        await cashierLookupRes.json(),
        `GET /api/products/lookup/${prod.barcode}`,
      );
    }

    const cashierListRes = await app.request(
      '/api/products',
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(cashierListRes.status).toBe(200);
    assertNoCostOrProfitKeys(await cashierListRes.json(), 'GET /api/products');
  }, 30_000);
});
