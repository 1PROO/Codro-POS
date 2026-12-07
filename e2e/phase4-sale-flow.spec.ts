import { expect, test, type Page } from '@playwright/test';
import {
  calculateLineTotalPiastres,
  computeEan13CheckDigit,
  type SaleCashierDto,
} from '../packages/shared/src/index.ts';
import { ar } from '../apps/web/src/i18n/ar.ts';
import { loginViaUi } from './helpers/auth.ts';
import {
  closeTestDb,
  E2E_DEFAULT_PASSWORD,
  E2E_USERS,
  enableStoreFeature,
  getStockLevelForProduct,
  listSaleItemsForSale,
  listSalePaymentsForSale,
  listSalesForStore,
  listStockMovementsForStore,
  resetE2eDb,
  seedExtraUser,
  seedProductForE2e,
  seedScaleBarcodeConfigForE2e,
  type SeededE2eContext,
} from './helpers/db.ts';

let seeded: SeededE2eContext;

function collectForbiddenCostOrProfitPaths(
  value: unknown,
  path = 'root',
): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, idx) =>
      collectForbiddenCostOrProfitPaths(item, `${path}[${idx}]`),
    );
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }

  const hits: string[] = [];
  for (const [key, nested] of Object.entries(value)) {
    const nextPath = `${path}.${key}`;
    if (/cost|profit/i.test(key)) {
      hits.push(nextPath);
    }
    hits.push(...collectForbiddenCostOrProfitPaths(nested, nextPath));
  }
  return hits;
}

function assertNoCostOrProfitKeys(payload: unknown, label: string): void {
  const forbidden = collectForbiddenCostOrProfitPaths(payload);
  expect(
    forbidden,
    `Cashier payload "${label}" leaked cost/profit keys: ${forbidden.join(', ')}`,
  ).toEqual([]);
}

async function loginAndOpenShift(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await loginViaUi(page, username, password);
  await page.getByTestId('home-card-pos').click();
  await expect(page).toHaveURL(/\/pos$/);

  const openShiftForm = page.getByTestId('open-shift-form');
  await expect(openShiftForm).toBeVisible();
  await page.getByTestId('open-shift-submit').click();
  await expect(page.getByTestId('pos-active-shift-badge')).toBeVisible();
}

async function scanBarcodeOnPos(page: Page, barcode: string): Promise<void> {
  const input = page.getByTestId('pos-barcode-input');
  await input.click();
  await input.fill('');
  await page.keyboard.type(barcode, { delay: 10 });

  const [lookupRes] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/products/lookup/') &&
        res.request().method() === 'GET',
    ),
    page.keyboard.press('Enter'),
  ]);
  expect(lookupRes.status()).toBe(200);
}

async function submitManualWeightOnPos(
  page: Page,
  productId: string,
  weight: string,
  expectedPreviewEgp?: string,
): Promise<void> {
  await page.getByTestId('pos-add-product-select').selectOption(productId);
  await page.getByTestId('pos-add-selected-btn').click();
  await expect(page.getByTestId('pos-weight-modal')).toBeVisible();

  await page.getByTestId('pos-manual-weight-input').fill(weight);
  if (expectedPreviewEgp !== undefined) {
    await expect(page.getByTestId('pos-weight-preview-total')).toContainText(
      expectedPreviewEgp,
    );
  }
  await page.getByTestId('pos-weight-confirm').click();
  await expect(page.getByTestId('pos-weight-modal')).toBeHidden();
}

test.beforeEach(async () => {
  seeded = await resetE2eDb();
});

test.afterAll(async () => {
  await closeTestDb();
});

test('1. last-unit concurrent browser race: exactly one succeeds (#1) and one gets INSUFFICIENT_STOCK', async ({
  browser,
}) => {
  await seedExtraUser({
    storeId: seeded.store.id,
    username: 'cashier2',
    fullName: 'كريم الكاشير',
    role: 'cashier',
  });

  const unitProduct = await seedProductForE2e({
    storeId: seeded.store.id,
    createdBy: seeded.users.owner.id,
    sku: 'RACE-UNIT-1',
    nameAr: 'لبن جهينة ١ لتر',
    slug: 'race-unit-1',
    soldBy: 'unit',
    unitType: 'piece',
    costPricePiastres: 2500n,
    sellingPricePiastres: 3500n,
    initialStock: '1.000',
    primaryBarcode: '6229000000011',
  });

  const context1 = await browser.newContext();
  const context2 = await browser.newContext();

  try {
    const page1 = await context1.newPage();
    const page2 = await context2.newPage();

    await loginAndOpenShift(
      page1,
      E2E_USERS.cashier.username,
      E2E_USERS.cashier.password,
    );
    await loginAndOpenShift(page2, 'cashier2', E2E_DEFAULT_PASSWORD);

    await scanBarcodeOnPos(page1, '6229000000011');
    await expect(page1.getByTestId('pos-line-qty-0')).toHaveText('1');
    await page1.getByTestId('pos-exact-cash-btn').click();
    await expect(page1.getByTestId('pos-cash-amount-input')).toHaveValue(
      '35.00',
    );

    await scanBarcodeOnPos(page2, '6229000000011');
    await expect(page2.getByTestId('pos-line-qty-0')).toHaveText('1');
    await page2.getByTestId('pos-exact-cash-btn').click();
    await expect(page2.getByTestId('pos-cash-amount-input')).toHaveValue(
      '35.00',
    );

    const res1Promise = page1.waitForResponse(
      (res) =>
        res.url().includes('/api/sales') && res.request().method() === 'POST',
    );
    const res2Promise = page2.waitForResponse(
      (res) =>
        res.url().includes('/api/sales') && res.request().method() === 'POST',
    );

    await Promise.all([
      page1.getByTestId('pos-pay-btn').click(),
      page2.getByTestId('pos-pay-btn').click(),
    ]);

    const [res1, res2] = await Promise.all([res1Promise, res2Promise]);
    expect([res1.status(), res2.status()].sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);

    const winnerPage = res1.status() === 201 ? page1 : page2;
    const loserPage = res1.status() === 409 ? page1 : page2;

    await expect(winnerPage.getByTestId('pos-receipt-card')).toBeVisible();
    await expect(
      winnerPage.getByTestId('pos-receipt-invoice-number'),
    ).toHaveText('#1');
    await expect(winnerPage.getByTestId('pos-error-alert')).toHaveCount(0);

    await expect(loserPage.getByTestId('pos-error-alert')).toBeVisible();
    await expect(loserPage.getByTestId('pos-error-alert')).toContainText(
      ar.errors.INSUFFICIENT_STOCK,
    );
    await expect(loserPage.getByTestId('pos-receipt-card')).toHaveCount(0);

    const stock = await getStockLevelForProduct(
      seeded.store.id,
      unitProduct.id,
    );
    expect(stock?.quantity).toBe('0.000');

    const storeSales = await listSalesForStore(seeded.store.id);
    expect(storeSales).toHaveLength(1);
    expect(storeSales[0]?.invoiceNumber).toBe(1n);

    const saleMovements = await listStockMovementsForStore(
      seeded.store.id,
      'sale',
    );
    expect(saleMovements).toHaveLength(1);
    expect(saleMovements[0]?.quantityBefore).toBe('1.000');
    expect(saleMovements[0]?.quantityDelta).toBe('-1.000');
    expect(saleMovements[0]?.quantityAfter).toBe('0.000');

    const allMovements = await listStockMovementsForStore(seeded.store.id);
    expect(allMovements).toHaveLength(2);
  } finally {
    await Promise.all([context1.close(), context2.close()]);
  }
});

test('2. fractional kg concurrent browser race: 1.000 kg vs two 0.600 kg carts -> one succeeds, one fails, 0.400 kg left', async ({
  browser,
}) => {
  await enableStoreFeature(
    seeded.store.id,
    'weighted_items',
    seeded.users.owner.id,
  );

  await seedExtraUser({
    storeId: seeded.store.id,
    username: 'cashier2',
    fullName: 'كريم الكاشير',
    role: 'cashier',
  });

  const weightedProduct = await seedProductForE2e({
    storeId: seeded.store.id,
    createdBy: seeded.users.owner.id,
    sku: 'WT-RACE-1',
    nameAr: 'جبنة شيدر بالوزن',
    slug: 'wt-race-1',
    soldBy: 'weight',
    unitType: 'kg',
    costPricePiastres: 10000n,
    sellingPricePiastres: 20000n,
    initialStock: '1.000',
    primaryBarcode: '6229000000028',
  });

  const context1 = await browser.newContext();
  const context2 = await browser.newContext();

  try {
    const page1 = await context1.newPage();
    const page2 = await context2.newPage();

    await loginAndOpenShift(
      page1,
      E2E_USERS.cashier.username,
      E2E_USERS.cashier.password,
    );
    await loginAndOpenShift(page2, 'cashier2', E2E_DEFAULT_PASSWORD);

    // Browser 1 scans weighted barcode (opens manual weight modal) -> 0.600 kg
    await scanBarcodeOnPos(page1, '6229000000028');
    await expect(page1.getByTestId('pos-weight-modal')).toBeVisible();
    await page1.getByTestId('pos-manual-weight-input').fill('0.600');
    await expect(page1.getByTestId('pos-weight-preview-total')).toContainText(
      '120.00',
    );
    await page1.getByTestId('pos-weight-confirm').click();
    await expect(page1.getByTestId('pos-weight-modal')).toBeHidden();
    await expect(page1.getByTestId('pos-line-qty-0')).toContainText('0.600');
    await page1.getByTestId('pos-exact-cash-btn').click();

    // Browser 2 selects weighted product from picker (opens manual weight modal) -> 0.600 kg
    await submitManualWeightOnPos(page2, weightedProduct.id, '0.600', '120.00');
    await expect(page2.getByTestId('pos-line-qty-0')).toContainText('0.600');
    await page2.getByTestId('pos-exact-cash-btn').click();

    const res1Promise = page1.waitForResponse(
      (res) =>
        res.url().includes('/api/sales') && res.request().method() === 'POST',
    );
    const res2Promise = page2.waitForResponse(
      (res) =>
        res.url().includes('/api/sales') && res.request().method() === 'POST',
    );

    await Promise.all([
      page1.getByTestId('pos-pay-btn').click(),
      page2.getByTestId('pos-pay-btn').click(),
    ]);

    const [res1, res2] = await Promise.all([res1Promise, res2Promise]);
    expect([res1.status(), res2.status()].sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);

    const winnerPage = res1.status() === 201 ? page1 : page2;
    const loserPage = res1.status() === 409 ? page1 : page2;

    await expect(winnerPage.getByTestId('pos-receipt-card')).toBeVisible();
    await expect(
      winnerPage.getByTestId('pos-receipt-invoice-number'),
    ).toHaveText('#1');
    await expect(winnerPage.getByTestId('pos-receipt-total')).toContainText(
      '120.00',
    );
    await expect(winnerPage.getByTestId('pos-error-alert')).toHaveCount(0);

    await expect(loserPage.getByTestId('pos-error-alert')).toBeVisible();
    await expect(loserPage.getByTestId('pos-error-alert')).toContainText(
      ar.errors.INSUFFICIENT_STOCK,
    );
    await expect(loserPage.getByTestId('pos-receipt-card')).toHaveCount(0);

    const stock = await getStockLevelForProduct(
      seeded.store.id,
      weightedProduct.id,
    );
    expect(stock?.quantity).toBe('0.400');

    const storeSales = await listSalesForStore(seeded.store.id);
    expect(storeSales).toHaveLength(1);
    expect(storeSales[0]?.invoiceNumber).toBe(1n);

    const saleMovements = await listStockMovementsForStore(
      seeded.store.id,
      'sale',
    );
    expect(saleMovements).toHaveLength(1);
    expect(saleMovements[0]?.quantityBefore).toBe('1.000');
    expect(saleMovements[0]?.quantityDelta).toBe('-0.600');
    expect(saleMovements[0]?.quantityAfter).toBe('0.400');

    const allMovements = await listStockMovementsForStore(seeded.store.id);
    expect(allMovements).toHaveLength(2);
  } finally {
    await Promise.all([context1.close(), context2.close()]);
  }
});

test('3. double-click Pay idempotency + same-key concurrent replay & different-payload 409 IDEMPOTENCY_CONFLICT', async ({
  page,
}) => {
  const unitProduct = await seedProductForE2e({
    storeId: seeded.store.id,
    createdBy: seeded.users.owner.id,
    sku: 'IDEM-E2E-1',
    nameAr: 'سكر أبيض ١ كجم',
    slug: 'idem-e2e-1',
    soldBy: 'unit',
    unitType: 'piece',
    costPricePiastres: 1000n,
    sellingPricePiastres: 1500n,
    initialStock: '2.000',
    primaryBarcode: '6229000000035',
  });

  await loginAndOpenShift(
    page,
    E2E_USERS.cashier.username,
    E2E_USERS.cashier.password,
  );

  await scanBarcodeOnPos(page, '6229000000035');
  await expect(page.getByTestId('pos-line-qty-0')).toHaveText('1');
  await page.getByTestId('pos-exact-cash-btn').click();

  const salePostStatuses: number[] = [];
  page.on('response', (res) => {
    if (res.url().includes('/api/sales') && res.request().method() === 'POST') {
      salePostStatuses.push(res.status());
    }
  });

  await page.getByTestId('pos-pay-btn').dblclick();

  await expect(page.getByTestId('pos-receipt-card')).toBeVisible();
  await expect(page.getByTestId('pos-receipt-invoice-number')).toHaveText('#1');
  await expect(page.getByTestId('pos-error-alert')).toHaveCount(0);
  expect(salePostStatuses).toEqual([201]);

  const salesAfterDblClick = await listSalesForStore(seeded.store.id);
  expect(salesAfterDblClick).toHaveLength(1);
  expect(salesAfterDblClick[0]?.invoiceNumber).toBe(1n);

  const stockAfterDblClick = await getStockLevelForProduct(
    seeded.store.id,
    unitProduct.id,
  );
  expect(stockAfterDblClick?.quantity).toBe('1.000');

  // Same-session concurrent Promise.all of two fetch('/api/sales') calls with identical key & payload
  const sharedKey = 'e2e-same-session-idem-key';
  const samePayload = {
    idempotencyKey: sharedKey,
    items: [{ productId: unitProduct.id, quantity: '1' }],
    payments: [{ method: 'cash', amountPiastres: 1500 }],
  };

  const concurrentResults = await page.evaluate(async (payload) => {
    const send = () =>
      fetch('/api/sales', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).then(async (res) => ({
        status: res.status,
        body: (await res.json()) as {
          sale?: SaleCashierDto;
          idempotentReplay?: boolean;
          error?: { code: string };
        },
      }));

    return Promise.all([send(), send()]);
  }, samePayload);

  const statuses = concurrentResults.map((r) => r.status).sort((a, b) => a - b);
  expect(statuses).toEqual([200, 201]);

  const firstBody = concurrentResults[0]?.body;
  const secondBody = concurrentResults[1]?.body;
  expect(firstBody?.sale).toBeDefined();
  expect(secondBody?.sale).toBeDefined();
  expect(firstBody?.sale?.id).toBe(secondBody?.sale?.id);
  expect(firstBody?.sale?.invoiceNumber).toBe(2);
  expect(secondBody?.sale?.invoiceNumber).toBe(2);
  expect(
    [firstBody?.idempotentReplay, secondBody?.idempotentReplay].sort(),
  ).toEqual([false, true]);

  const stockAfterConcurrentReplay = await getStockLevelForProduct(
    seeded.store.id,
    unitProduct.id,
  );
  expect(stockAfterConcurrentReplay?.quantity).toBe('0.000');

  const salesAfterReplay = await listSalesForStore(seeded.store.id);
  expect(salesAfterReplay).toHaveLength(2);

  // Same idempotencyKey with a DIFFERENT payload MUST return 409 IDEMPOTENCY_CONFLICT (never old invoice)
  const conflictResult = await page.evaluate(
    async (payload) => {
      const res = await fetch('/api/sales', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return {
        status: res.status,
        body: (await res.json()) as {
          sale?: unknown;
          error?: { code: string };
        },
      };
    },
    {
      idempotencyKey: sharedKey,
      items: [{ productId: unitProduct.id, quantity: '2' }],
      payments: [{ method: 'cash', amountPiastres: 3000 }],
    },
  );

  expect(conflictResult.status).toBe(409);
  expect(conflictResult.body.error?.code).toBe('IDEMPOTENCY_CONFLICT');
  expect(conflictResult.body.sale).toBeUndefined();

  expect(await listSalesForStore(seeded.store.id)).toHaveLength(2);
  const finalStock = await getStockLevelForProduct(
    seeded.store.id,
    unitProduct.id,
  );
  expect(finalStock?.quantity).toBe('0.000');
});

test('4. oversell error, price & weight scale barcodes, manual 0.335 kg rounding, mixed payment, and zero cost/profit leak', async ({
  page,
}) => {
  await enableStoreFeature(
    seeded.store.id,
    'weighted_items',
    seeded.users.owner.id,
  );

  await seedScaleBarcodeConfigForE2e({
    storeId: seeded.store.id,
    name: 'EAN-13 Weight 20',
    prefix: '20',
    barcodeLength: 13,
    productCodeLength: 5,
    valueType: 'weight',
    valueLength: 5,
    valueDecimals: 3,
    hasCheckDigit: true,
    isActive: true,
  });

  await seedScaleBarcodeConfigForE2e({
    storeId: seeded.store.id,
    name: 'EAN-13 Price 21',
    prefix: '21',
    barcodeLength: 13,
    productCodeLength: 5,
    valueType: 'price',
    valueLength: 5,
    valueDecimals: 2,
    hasCheckDigit: true,
    isActive: true,
  });

  const unitProduct = await seedProductForE2e({
    storeId: seeded.store.id,
    createdBy: seeded.users.owner.id,
    sku: 'UNIT-OVER-1',
    nameAr: 'عصير تفاح ١ لتر',
    slug: 'unit-over-1',
    soldBy: 'unit',
    unitType: 'piece',
    costPricePiastres: 1000n,
    sellingPricePiastres: 1500n,
    initialStock: '2.000',
    primaryBarcode: '6229000000042',
  });

  const productA = await seedProductForE2e({
    storeId: seeded.store.id,
    createdBy: seeded.users.owner.id,
    sku: '20001',
    nameAr: 'جبنة رومي قديمة',
    slug: 'cheese-20001',
    soldBy: 'weight',
    unitType: 'kg',
    costPricePiastres: 9000n,
    sellingPricePiastres: 12500n,
    initialStock: '5.000',
    primaryBarcode: '6229000000059',
  });

  const productB = await seedProductForE2e({
    storeId: seeded.store.id,
    createdBy: seeded.users.owner.id,
    sku: '21001',
    nameAr: 'لحم مفروم بلدي',
    slug: 'beef-21001',
    soldBy: 'weight',
    unitType: 'kg',
    costPricePiastres: 7000n,
    sellingPricePiastres: 10000n,
    initialStock: '5.000',
    primaryBarcode: '6229000000066',
  });

  // Verify the exact arithmetic assumption in the test scenario
  expect(calculateLineTotalPiastres(335n, 12500n)).toBe(4188n);

  await loginAndOpenShift(
    page,
    E2E_USERS.cashier.username,
    E2E_USERS.cashier.password,
  );

  // Try selling quantity 3 of unit product (stock = 2.000) -> INSUFFICIENT_STOCK
  await scanBarcodeOnPos(page, '6229000000042');
  await page.getByTestId('pos-inc-qty-0').click();
  await page.getByTestId('pos-inc-qty-0').click();
  await expect(page.getByTestId('pos-line-qty-0')).toHaveText('3');
  await page.getByTestId('pos-exact-cash-btn').click();

  const [oversellRes] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/sales') && res.request().method() === 'POST',
    ),
    page.getByTestId('pos-pay-btn').click(),
  ]);
  expect(oversellRes.status()).toBe(409);

  await expect(page.getByTestId('pos-error-alert')).toBeVisible();
  await expect(page.getByTestId('pos-error-alert')).toContainText(
    ar.errors.INSUFFICIENT_STOCK,
  );
  await expect(page.getByTestId('pos-receipt-card')).toHaveCount(0);
  expect(await listSalesForStore(seeded.store.id)).toHaveLength(0);

  // Correct quantity to 1
  await page.getByTestId('pos-dec-qty-0').click();
  await page.getByTestId('pos-dec-qty-0').click();
  await expect(page.getByTestId('pos-line-qty-0')).toHaveText('1');
  await expect(page.getByTestId('pos-line-total-0')).toHaveText('15.00');

  // Scan weight scale barcode for 0.250 kg on product A (20 + 20001 + 00250 + checkDigit)
  const weightPayload12 = '202000100250';
  const weightScaleBarcode = `${weightPayload12}${computeEan13CheckDigit(weightPayload12)}`;
  await scanBarcodeOnPos(page, weightScaleBarcode);
  await expect(page.getByTestId('pos-line-qty-1')).toContainText('0.250');
  await expect(page.getByTestId('pos-line-total-1')).toHaveText('31.25');

  // Scan price scale barcode encoding 33.33 EGP (3333 piastres) on product B (21 + 21001 + 03333 + checkDigit)
  const pricePayload12 = '212100103333';
  const priceScaleBarcode = `${pricePayload12}${computeEan13CheckDigit(pricePayload12)}`;
  await scanBarcodeOnPos(page, priceScaleBarcode);
  await expect(page.getByTestId('pos-line-qty-2')).toContainText('0.333');
  await expect(page.getByTestId('pos-line-total-2')).toHaveText('33.33');

  // Manually weigh 0.335 kg on product A (calculateLineTotalPiastres(335n, 12500n) = 4188 piastres)
  await submitManualWeightOnPos(page, productA.id, '0.335', '41.88');
  await expect(page.getByTestId('pos-line-qty-3')).toContainText('0.335');
  await expect(page.getByTestId('pos-line-total-3')).toHaveText('41.88');

  // Subtotal = 1500 + 3125 + 3333 + 4188 = 12146 piastres (121.46 EGP)
  await expect(page.getByTestId('pos-total-display')).toContainText('121.46');

  // Mixed payment: Card 50.00 + Cash 100.00 -> Paid 150.00, Change 28.54
  await page.getByTestId('pos-payment-method').selectOption('mixed');
  await page.getByTestId('pos-card-amount-input').fill('50.00');
  await page.getByTestId('pos-card-ref-input').fill('AUTH-4001');
  await page.getByTestId('pos-cash-amount-input').fill('100.00');
  await expect(page.getByTestId('pos-change-display')).toContainText('28.54');

  const [createSaleRes] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/sales') && res.request().method() === 'POST',
    ),
    page.getByTestId('pos-pay-btn').click(),
  ]);
  expect(createSaleRes.status()).toBe(201);
  const postSaleBody = (await createSaleRes.json()) as { sale: SaleCashierDto };
  assertNoCostOrProfitKeys(postSaleBody, 'POST /api/sales (cashier)');

  // UI receipt card checks
  const receipt = page.getByTestId('pos-receipt-card');
  await expect(receipt).toBeVisible();
  await expect(page.getByTestId('pos-receipt-invoice-number')).toHaveText('#1');
  await expect(page.getByTestId('pos-receipt-total')).toContainText('121.46');
  await expect(page.getByTestId('pos-receipt-paid')).toContainText('150.00');
  await expect(page.getByTestId('pos-receipt-change')).toContainText('28.54');
  await expect(receipt).toContainText('AUTH-4001');
  await expect(page.getByTestId('pos-receipt-manager-summary')).toHaveCount(0);

  // Verify GET /api/sales returns zero cost/profit keys anywhere in JSON
  const listSalesJson = await page.evaluate(async () => {
    const res = await fetch('/api/sales', { credentials: 'include' });
    return { status: res.status, body: (await res.json()) as unknown };
  });
  expect(listSalesJson.status).toBe(200);
  assertNoCostOrProfitKeys(listSalesJson.body, 'GET /api/sales (cashier)');

  // Also load shift sales in UI and inspect receipt again
  await page.getByTestId('pos-new-sale-btn').click();
  const [uiListSalesRes] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/sales') && res.request().method() === 'GET',
    ),
    page.getByTestId('pos-load-shift-sales-btn').click(),
  ]);
  expect(uiListSalesRes.status()).toBe(200);
  assertNoCostOrProfitKeys(
    await uiListSalesRes.json(),
    'UI GET /api/sales (cashier)',
  );
  await expect(page.getByTestId('pos-shift-sales-table')).toContainText('#1');
  await expect(page.getByTestId('pos-shift-sales-table')).toContainText(
    '121.46',
  );

  // Verify DB records
  const storeSales = await listSalesForStore(seeded.store.id);
  expect(storeSales).toHaveLength(1);
  const savedSale = storeSales[0]!;
  expect(savedSale.invoiceNumber).toBe(1n);
  expect(savedSale.paymentMethod).toBe('mixed');
  expect(savedSale.subtotalPiastres).toBe(12146n);
  expect(savedSale.totalPiastres).toBe(12146n);
  expect(savedSale.paidPiastres).toBe(15000n);
  expect(savedSale.changePiastres).toBe(2854n);

  const savedItems = await listSaleItemsForSale(seeded.store.id, savedSale.id);
  expect(savedItems).toHaveLength(4);
  const savedUnitItem = savedItems.find((i) => i.productId === unitProduct.id);
  const savedWeightScaleItem = savedItems.find(
    (i) => i.productId === productA.id && i.quantity === '0.250',
  );
  const savedPriceScaleItem = savedItems.find(
    (i) => i.productId === productB.id,
  );
  const savedManualWeightItem = savedItems.find(
    (i) => i.productId === productA.id && i.quantity === '0.335',
  );

  expect(savedUnitItem?.lineTotalPiastres).toBe(1500n);
  expect(savedWeightScaleItem?.lineTotalPiastres).toBe(3125n);
  expect(savedPriceScaleItem?.quantity).toBe('0.333');
  expect(savedPriceScaleItem?.unitPricePiastres).toBe(10000n);
  expect(savedPriceScaleItem?.lineTotalPiastres).toBe(3333n);
  expect(savedManualWeightItem?.lineTotalPiastres).toBe(4188n);

  const savedPayments = await listSalePaymentsForSale(
    seeded.store.id,
    savedSale.id,
  );
  expect(savedPayments).toHaveLength(2);
  const cashPayment = savedPayments.find((p) => p.method === 'cash');
  const cardPayment = savedPayments.find((p) => p.method === 'card');
  expect(cashPayment).toMatchObject({
    method: 'cash',
    amountPiastres: 10000n,
    reference: null,
  });
  expect(cardPayment).toMatchObject({
    method: 'card',
    amountPiastres: 5000n,
    reference: 'AUTH-4001',
  });

  const saleMovements = await listStockMovementsForStore(
    seeded.store.id,
    'sale',
  );
  expect(saleMovements).toHaveLength(4);

  expect(
    (await getStockLevelForProduct(seeded.store.id, unitProduct.id))?.quantity,
  ).toBe('1.000');
  expect(
    (await getStockLevelForProduct(seeded.store.id, productA.id))?.quantity,
  ).toBe('4.415');
  expect(
    (await getStockLevelForProduct(seeded.store.id, productB.id))?.quantity,
  ).toBe('4.667');
});
