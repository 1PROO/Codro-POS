import { expect, test } from '@playwright/test';
import {
  computeEan13CheckDigit,
  parseQuantityToMilli,
} from '../packages/shared/src/index.ts';
import { ar } from '../apps/web/src/i18n/ar.ts';
import { loginViaUi, logoutViaUi } from './helpers/auth.ts';
import {
  closeTestDb,
  E2E_USERS,
  findProductBySku,
  getStockLevelForProduct,
  listAuditLogsForStore,
  listProductBarcodesForProduct,
  listSaleItemsForSale,
  listStockMovementsForProduct,
  resetE2eDb,
  seedHistoricalSaleSnapshot,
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

test.beforeEach(async () => {
  seeded = await resetE2eDb();
});

test.afterAll(async () => {
  await closeTestDb();
});

test('1. owner creates 5 products via keyboard-wedge scan + Enter, adds pack barcode, and verifies barcode lookup', async ({
  page,
}) => {
  await loginViaUi(page, E2E_USERS.owner.username, E2E_USERS.owner.password);

  // Create a category first in Store Settings
  await page.getByTestId('nav-settings').click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByTestId('categories-section')).toBeVisible();

  await page.getByTestId('category-name-ar-input').fill('مشروبات وعصائر');
  await page.getByTestId('category-name-en-input').fill('Beverages');
  await page.getByTestId('category-slug-input').fill('beverages');
  await page.getByTestId('category-sort-input').fill('1');
  await page.getByTestId('category-submit-btn').click();
  await expect(page.getByTestId('category-row-beverages')).toBeVisible();

  // Navigate to Products page
  await page.getByTestId('nav-products').click();
  await expect(page).toHaveURL(/\/products$/);

  const productsToCreate = [
    {
      sku: 'BEV-001',
      nameAr: 'مياه معدنية 1.5 لتر',
      nameEn: 'Mineral Water 1.5L',
      slug: 'mineral-water-1500ml',
      barcode: '6221000001011',
      cost: '4.50',
      selling: '7.00',
      initialStock: '24.000',
      useCategory: true,
    },
    {
      sku: 'BEV-002',
      nameAr: 'عصير برتقال 1 لتر',
      nameEn: 'Orange Juice 1L',
      slug: 'orange-juice-1l',
      barcode: '6221000001028',
      cost: '18.00',
      selling: '25.00',
      initialStock: '12.000',
      useCategory: true,
    },
    {
      sku: 'BEV-003',
      nameAr: 'شاي أسود 250 جم',
      nameEn: 'Black Tea 250g',
      slug: 'black-tea-250g',
      barcode: '6221000001035',
      cost: '35.00',
      selling: '45.00',
      initialStock: '10.000',
      useCategory: false,
    },
    {
      sku: 'BEV-004',
      nameAr: 'قهوة سريعة الذوبان',
      nameEn: 'Instant Coffee',
      slug: 'instant-coffee-jar',
      barcode: '6221000001042',
      cost: '70.00',
      selling: '95.00',
      initialStock: '8.000',
      useCategory: false,
    },
    {
      sku: 'BEV-005',
      nameAr: 'لبن كامل الدسم 1 لتر',
      nameEn: 'Full Fat Milk 1L',
      slug: 'full-fat-milk-1l',
      barcode: '6221000001059',
      cost: '28.00',
      selling: '36.00',
      initialStock: '15.000',
      useCategory: false,
    },
  ];

  for (const item of productsToCreate) {
    await page.getByTestId('add-product-btn').click();
    await expect(page.getByTestId('product-form-panel')).toBeVisible();

    await page.getByTestId('product-sku-input').fill(item.sku);
    await page.getByTestId('product-name-ar-input').fill(item.nameAr);
    await page.getByTestId('product-name-en-input').fill(item.nameEn);
    await page.getByTestId('product-slug-input').fill(item.slug);

    if (item.useCategory) {
      await page
        .getByTestId('product-category-select')
        .selectOption({ label: 'مشروبات وعصائر' });
    }

    // Keyboard-wedge barcode scanner simulation: rapid keystrokes + Enter
    const barcodeInput = page.getByTestId('product-primary-barcode-input');
    await barcodeInput.click();
    await page.keyboard.type(item.barcode, { delay: 10 });
    await page.keyboard.press('Enter');

    // Scanner Enter must NOT prematurely submit the form
    await expect(page.getByTestId('product-form-panel')).toBeVisible();
    await expect(barcodeInput).toHaveValue(item.barcode);

    await page.getByTestId('product-cost-price-input').fill(item.cost);
    await page.getByTestId('product-selling-price-input').fill(item.selling);
    await page
      .getByTestId('product-initial-stock-input')
      .fill(item.initialStock);

    await page.getByTestId('product-save-btn').click();
    await expect(page.getByTestId('product-form-panel')).toBeHidden();
    await expect(page.getByTestId(`product-row-${item.sku}`)).toBeVisible();
  }

  // Add a secondary pack barcode (12.000) to BEV-001 via keyboard-wedge scan + Enter
  const packBarcode = '6221000001998';
  await page.getByTestId('edit-product-BEV-001').click();
  await expect(page.getByTestId('product-barcodes-manager')).toBeVisible();

  await page.getByTestId('extra-pack-qty-input').fill('12.000');
  const extraBarcodeInput = page.getByTestId('extra-barcode-input');
  await extraBarcodeInput.click();
  await page.keyboard.type(packBarcode, { delay: 10 });
  await page.keyboard.press('Enter');

  await expect(page.getByTestId(`delete-barcode-${packBarcode}`)).toBeVisible();
  await expect(page.getByTestId('product-barcodes-manager')).toContainText(
    '12.000',
  );

  await page.getByRole('button', { name: ar.common.cancel }).click();
  await expect(page.getByTestId('product-form-panel')).toBeHidden();

  // Confirm pack barcode badge appears in table row
  await expect(page.getByTestId('product-row-BEV-001')).toContainText(
    `${packBarcode} × 12.000`,
  );

  // Verify GET /api/products/lookup/:barcode resolves all 5 primary barcodes and pack barcode
  for (const item of productsToCreate) {
    const lookupRes = await page.request.get(
      `/api/products/lookup/${item.barcode}`,
    );
    expect(lookupRes.status()).toBe(200);
    const body = (await lookupRes.json()) as {
      kind: string;
      product: { sku: string };
      packQuantity: string;
    };
    expect(body.kind).toBe('product');
    expect(body.product.sku).toBe(item.sku);
    expect(body.packQuantity).toBe('1.000');
  }

  const packLookupRes = await page.request.get(
    `/api/products/lookup/${packBarcode}`,
  );
  expect(packLookupRes.status()).toBe(200);
  const packBody = (await packLookupRes.json()) as {
    kind: string;
    product: { sku: string };
    packQuantity: string;
  };
  expect(packBody.kind).toBe('product');
  expect(packBody.product.sku).toBe('BEV-001');
  expect(packBody.packQuantity).toBe('12.000');

  // Verify UI global keyboard-wedge barcode scan resolves and displays product in list
  await page.getByRole('heading', { name: ar.products.title }).click();
  await page.keyboard.type(packBarcode, { delay: 10 });
  await page.keyboard.press('Enter');

  await expect(page.getByTestId('barcode-lookup-banner')).toBeVisible();
  await expect(page.getByTestId('barcode-lookup-banner')).toContainText(
    'BEV-001',
  );
  await expect(page.getByTestId('product-row-BEV-001')).toBeVisible();
  await expect(page.getByTestId('product-row-BEV-002')).toHaveCount(0);
});

test('2. weighted_items disabled by default returns 403 FEATURE_DISABLED, then owner enables, configures presets + sample-label infer, and creates weighted kg product', async ({
  page,
}) => {
  await loginViaUi(page, E2E_USERS.owner.username, E2E_USERS.owner.password);

  // While weighted_items=false, server enforces 403 FEATURE_DISABLED
  const scaleListDisabled = await page.request.get('/api/scale-configs');
  expect(scaleListDisabled.status()).toBe(403);
  const scaleErr = (await scaleListDisabled.json()) as {
    error: { code: string };
  };
  expect(scaleErr.error.code).toBe('FEATURE_DISABLED');

  const createWeightedDisabled = await page.request.post('/api/products', {
    data: {
      sku: 'WT-BLOCKED',
      nameAr: 'جبنة رومي قديمة',
      slug: 'wt-blocked',
      soldBy: 'weight',
      unitType: 'kg',
      costPricePiastres: 15000,
      sellingPricePiastres: 21000,
    },
  });
  expect(createWeightedDisabled.status()).toBe(403);
  const prodErr = (await createWeightedDisabled.json()) as {
    error: { code: string };
  };
  expect(prodErr.error.code).toBe('FEATURE_DISABLED');

  // Navigating to /scale-configs shows disabled notice, linking to /settings
  await page.getByTestId('home-card-scale-configs').click();
  await expect(page).toHaveURL(/\/scale-configs$/);
  await expect(
    page.getByTestId('weighted-items-disabled-notice'),
  ).toBeVisible();

  await page.getByTestId('go-to-settings-link').click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByTestId('store-features-panel')).toBeVisible();
  await expect(page.getByTestId('feature-row-weighted_items')).toContainText(
    ar.common.disabled,
  );

  // Enable weighted_items in Store Settings UI
  const [toggleRes] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/store/features/weighted_items') &&
        res.request().method() === 'PATCH',
    ),
    page.getByTestId('feature-toggle-weighted_items').click(),
  ]);
  expect(toggleRes.status()).toBe(200);
  await expect(page.getByTestId('feature-row-weighted_items')).toContainText(
    ar.common.enabled,
  );

  const featureLogs = await listAuditLogsForStore(
    seeded.store.id,
    'store_feature.updated',
  );
  expect(featureLogs.length).toBeGreaterThanOrEqual(1);
  expect(featureLogs[0]?.metadata).toMatchObject({
    featureKey: 'weighted_items',
    previousEnabled: false,
    enabled: true,
  });

  // Navigate to Scale Configs and add a preset config (index 1: prefix 21 price)
  await page.getByTestId('nav-scale-configs').click();
  await expect(page).toHaveURL(/\/scale-configs$/);
  await expect(page.getByTestId('scale-infer-section')).toBeVisible();

  await page.getByTestId('scale-preset-select').selectOption('1');
  await expect(page.getByTestId('scale-prefix-input')).toHaveValue('21');
  await page.getByTestId('scale-create-btn').click();
  await expect(page.getByTestId('scale-row-21')).toBeVisible();

  // Learn from a sample label (prefix 20 weight: 20 + 12345 + 00750 + checkDigit)
  const payload12 = '201234500750';
  const sampleBarcode = `${payload12}${computeEan13CheckDigit(payload12)}`;

  const sampleInput = page.getByTestId('infer-sample-barcode');
  await sampleInput.click();
  await page.keyboard.type(sampleBarcode, { delay: 10 });
  await page.keyboard.press('Enter');
  await expect(sampleInput).toHaveValue(sampleBarcode);

  await page.getByTestId('infer-product-code').fill('12345');
  await page.getByTestId('infer-value-type').selectOption('weight');
  await page.getByTestId('infer-known-value').fill('0.750');
  await page.getByTestId('infer-name').fill('ميزان الأجبان الرئيسي');

  await page.getByTestId('infer-scale-btn').click();
  const preview = page.getByTestId('infer-preview');
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('20');
  await expect(preview).toContainText('0.750');
  await expect(preview).toContainText(ar.common.yes);

  await page.getByTestId('save-inferred-btn').click();
  await expect(page.getByTestId('scale-row-20')).toBeVisible();

  // Create a weighted item (kg) in Products UI matching code 12345
  await page.getByTestId('nav-products').click();
  await expect(page).toHaveURL(/\/products$/);

  await page.getByTestId('add-product-btn').click();
  await page.getByTestId('product-sku-input').fill('12345');
  await page.getByTestId('product-name-ar-input').fill('جبنة شيدر بالوزن');
  await page.getByTestId('product-slug-input').fill('cheddar-cheese-kg');
  await page.getByTestId('product-sold-by-select').selectOption('weight');
  await expect(page.getByTestId('product-unit-type-select')).toHaveValue('kg');
  await page.getByTestId('product-cost-price-input').fill('180.00');
  await page.getByTestId('product-selling-price-input').fill('240.00');
  await page.getByTestId('product-initial-stock-input').fill('10.000');

  await page.getByTestId('product-save-btn').click();
  await expect(page.getByTestId('product-form-panel')).toBeHidden();
  await expect(page.getByTestId('product-row-12345')).toBeVisible();

  // Verify scale barcode lookup resolves the weighted item & weight 0.750
  const scaleLookupRes = await page.request.get(
    `/api/products/lookup/${sampleBarcode}`,
  );
  expect(scaleLookupRes.status()).toBe(200);
  const scaleLookupBody = (await scaleLookupRes.json()) as {
    kind: string;
    product: { sku: string; soldBy: string; unitType: string };
    parsed: { valueType: string; quantity: string; quantityMilli: number };
  };
  expect(scaleLookupBody.kind).toBe('scale');
  expect(scaleLookupBody.product.sku).toBe('12345');
  expect(scaleLookupBody.product.soldBy).toBe('weight');
  expect(scaleLookupBody.product.unitType).toBe('kg');
  expect(scaleLookupBody.parsed.valueType).toBe('weight');
  expect(scaleLookupBody.parsed.quantity).toBe('0.750');
  expect(scaleLookupBody.parsed.quantityMilli).toBe(750);
});

test('3. CSV bulk import creates valid rows, surfaces row-level validation errors, and skips invalid rows', async ({
  page,
}) => {
  await loginViaUi(page, E2E_USERS.owner.username, E2E_USERS.owner.password);

  await page.getByTestId('home-card-products').click();
  await expect(page).toHaveURL(/\/products$/);

  await page.getByTestId('open-csv-import-btn').click();
  await expect(page.getByTestId('csv-import-panel')).toBeVisible();

  const csvPayload = [
    'sku,name_ar,name_en,slug,category_slug,sold_by,unit_type,cost_price_piastres,selling_price_piastres,barcode,pack_quantity,initial_stock,is_published',
    'CSV-VALID-1,زيت عباد شمس 1 لتر,Sunflower Oil 1L,csv-valid-1,,unit,piece,4500,5800,6223000000103,1.000,12.000,true',
    'CSV-BAD-1,صنف بسعر سالب,Negative Cost Item,csv-bad-1,,unit,piece,-500,1200,6223000000202,1.000,3.000,false',
  ].join('\n');

  await page.getByTestId('csv-textarea').fill(csvPayload);

  const [importRes] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/products/import-csv') &&
        res.request().method() === 'POST',
    ),
    page.getByTestId('csv-import-submit').click(),
  ]);
  expect(importRes.status()).toBe(200);
  const importBody = (await importRes.json()) as {
    totalRows: number;
    createdCount: number;
    skippedCount: number;
    errors: Array<{ rowNumber: number; sku?: string; field?: string }>;
  };
  expect(importBody.totalRows).toBe(2);
  expect(importBody.createdCount).toBe(1);
  expect(importBody.skippedCount).toBe(1);
  expect(importBody.errors.length).toBeGreaterThanOrEqual(1);

  await expect(page.getByTestId('csv-import-result')).toBeVisible();
  const errorsTable = page.getByTestId('csv-import-errors-table');
  await expect(errorsTable).toBeVisible();
  await expect(errorsTable).toContainText('CSV-BAD-1');
  await expect(errorsTable).toContainText('costPricePiastres');

  await page.getByRole('button', { name: ar.common.cancel }).click();
  await expect(page.getByTestId('product-row-CSV-VALID-1')).toBeVisible();
  await expect(page.getByTestId('product-row-CSV-BAD-1')).toHaveCount(0);

  const validDb = await findProductBySku(seeded.store.id, 'CSV-VALID-1');
  const invalidDb = await findProductBySku(seeded.store.id, 'CSV-BAD-1');
  expect(validDb).not.toBeNull();
  expect(validDb?.costPricePiastres).toBe(4500n);
  expect(validDb?.sellingPricePiastres).toBe(5800n);
  expect(invalidDb).toBeNull();
});

test('4. stock receiving via barcode scan updates quantity and weighted-average cost in UI and DB', async ({
  page,
}) => {
  await loginViaUi(page, E2E_USERS.owner.username, E2E_USERS.owner.password);

  // Create product with initialStock=5.000 and cost=2000 piastres (20.00 EGP)
  const productBarcode = '6224000000018';
  const createRes = await page.request.post('/api/products', {
    data: {
      sku: 'STOCK-WAC-1',
      nameAr: 'أرز بسمتي هندي 1 كجم',
      slug: 'basmati-rice-1kg',
      soldBy: 'unit',
      unitType: 'piece',
      costPricePiastres: 2000,
      sellingPricePiastres: 3500,
      initialStock: '5.000',
      primaryBarcode: productBarcode,
      packQuantity: '1.000',
    },
  });
  expect(createRes.status()).toBe(201);

  await page.getByTestId('home-card-stock').click();
  await expect(page).toHaveURL(/\/stock$/);

  // Scan barcode via keyboard-wedge input + Enter
  const scanInput = page.getByTestId('stock-barcode-input');
  await scanInput.click();
  await page.keyboard.type(productBarcode, { delay: 10 });
  await page.keyboard.press('Enter');

  await expect(page.getByTestId('stock-selected-product-banner')).toBeVisible();
  await expect(page.getByTestId('stock-selected-product-quantity')).toHaveText(
    '5.000',
  );
  await expect(page.getByTestId('stock-selected-product-cost')).toHaveText(
    '20.00',
  );

  // Receive 15.000 units at 30.00 EGP (3000 piastres)
  // Expected WAC: (5*2000 + 15*3000) / 20 = 55000 / 20 = 2750 piastres (27.50 EGP)
  await page.getByTestId('stock-quantity-input').fill('15.000');
  await page.getByTestId('stock-unit-cost-input').fill('30.00');
  await page.getByTestId('stock-reason-input').fill('توريد فاتورة رقم 105');
  await page.getByTestId('stock-reference-input').fill('PO-E2E-105');

  const [receiveRes] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/stock/receive') &&
        res.request().method() === 'POST',
    ),
    page.getByTestId('stock-receive-submit').click(),
  ]);
  expect(receiveRes.status()).toBe(200);

  await expect(page.getByTestId('stock-receive-success')).toBeVisible();
  await expect(page.getByTestId('stock-updated-cost')).toHaveText('27.50');
  await expect(page.getByTestId('stock-selected-product-quantity')).toHaveText(
    '20.000',
  );
  await expect(page.getByTestId('stock-selected-product-cost')).toHaveText(
    '27.50',
  );

  const movementsTable = page.getByTestId('stock-movements-table');
  await expect(movementsTable).toBeVisible();
  await expect(movementsTable).toContainText('15.000');
  await expect(movementsTable).toContainText('20.000');
  await expect(movementsTable).toContainText('30.00');

  // Verify DB tables match exactly
  const dbProduct = await findProductBySku(seeded.store.id, 'STOCK-WAC-1');
  expect(dbProduct).not.toBeNull();
  expect(dbProduct?.costPricePiastres).toBe(2750n);

  const dbStock = await getStockLevelForProduct(seeded.store.id, dbProduct!.id);
  expect(dbStock).not.toBeNull();
  expect(parseQuantityToMilli(dbStock!.quantity)).toBe(20_000n);

  const dbMovements = await listStockMovementsForProduct(
    seeded.store.id,
    dbProduct!.id,
  );
  expect(dbMovements).toHaveLength(2);
  const purchaseMovement = dbMovements[1];
  expect(purchaseMovement?.movementType).toBe('purchase');
  expect(purchaseMovement?.quantityBefore).toBe('5.000');
  expect(purchaseMovement?.quantityDelta).toBe('15.000');
  expect(purchaseMovement?.quantityAfter).toBe('20.000');
  expect(purchaseMovement?.unitCostPiastres).toBe(3000n);

  const receiveLogs = await listAuditLogsForStore(
    seeded.store.id,
    'stock.received',
  );
  expect(receiveLogs.length).toBeGreaterThanOrEqual(1);
  expect(receiveLogs[0]?.metadata).toMatchObject({
    quantityBefore: '5.000',
    quantityDelta: '15.000',
    quantityAfter: '20.000',
    unitCostPiastres: 3000,
    previousCostPricePiastres: 2000,
    newCostPricePiastres: 2750,
    reference: 'PO-E2E-105',
  });
});

test('5. editing selling/cost price preserves historical sale_items snapshots and cashier never sees cost or profit', async ({
  page,
}) => {
  await loginViaUi(page, E2E_USERS.owner.username, E2E_USERS.owner.password);

  const barcode = '6225000000015';
  const createRes = await page.request.post('/api/products', {
    data: {
      sku: 'HIST-SNAP-1',
      nameAr: 'صلصة طماطم 400 جم',
      slug: 'tomato-paste-400g',
      soldBy: 'unit',
      unitType: 'piece',
      costPricePiastres: 700,
      sellingPricePiastres: 1000,
      initialStock: '20.000',
      primaryBarcode: barcode,
      packQuantity: '1.000',
    },
  });
  expect(createRes.status()).toBe(201);

  const dbProdBefore = await findProductBySku(seeded.store.id, 'HIST-SNAP-1');
  expect(dbProdBefore).not.toBeNull();
  const barcodesBefore = await listProductBarcodesForProduct(
    seeded.store.id,
    dbProdBefore!.id,
  );
  expect(barcodesBefore).toHaveLength(1);

  // Seed historical shift + sale + sale_items snapshot at unitPrice=1000n, unitCost=700n
  const { sale } = await seedHistoricalSaleSnapshot({
    storeId: seeded.store.id,
    cashierId: seeded.users.cashier.id,
    productId: dbProdBefore!.id,
    productNameAr: dbProdBefore!.nameAr,
    barcode,
    quantity: '2.000',
    unitPricePiastres: 1000n,
    unitCostPiastres: 700n,
  });

  // Owner edits product price (10.00 -> 15.00) and cost (7.00 -> 9.00) via UI
  await page.getByTestId('home-card-products').click();
  await expect(page).toHaveURL(/\/products$/);
  await expect(page.getByTestId('product-row-HIST-SNAP-1')).toBeVisible();

  await page.getByTestId('edit-product-HIST-SNAP-1').click();
  await expect(page.getByTestId('product-form-panel')).toBeVisible();

  await page.getByTestId('product-cost-price-input').fill('9.00');
  await page.getByTestId('product-selling-price-input').fill('15.00');
  await page.getByTestId('product-save-btn').click();
  await expect(page.getByTestId('product-form-panel')).toBeHidden();

  const ownerRow = page.getByTestId('product-row-HIST-SNAP-1');
  await expect(ownerRow).toContainText('9.00');
  await expect(ownerRow).toContainText('15.00');

  // Verify audit_logs recorded product.updated with previous/new prices
  const updateLogs = await listAuditLogsForStore(
    seeded.store.id,
    'product.updated',
  );
  expect(updateLogs.length).toBeGreaterThanOrEqual(1);
  expect(updateLogs[0]?.metadata).toMatchObject({
    previousSellingPricePiastres: 1000,
    newSellingPricePiastres: 1500,
    previousCostPricePiastres: 700,
    newCostPricePiastres: 900,
  });

  // Historical sale_items snapshot MUST retain old unitPricePiastres=1000n & unitCostPiastres=700n
  const historicalItems = await listSaleItemsForSale(seeded.store.id, sale.id);
  expect(historicalItems).toHaveLength(1);
  expect(historicalItems[0]?.unitPricePiastres).toBe(1000n);
  expect(historicalItems[0]?.unitCostPiastres).toBe(700n);
  expect(historicalItems[0]?.lineTotalPiastres).toBe(2000n);
  expect(historicalItems[0]?.lineCostPiastres).toBe(1400n);
  expect(historicalItems[0]?.lineProfitPiastres).toBe(600n);

  // Log out and log in as cashier
  await logoutViaUi(page);
  await loginViaUi(
    page,
    E2E_USERS.cashier.username,
    E2E_USERS.cashier.password,
  );

  // Navigate to Products as cashier and inspect both UI & network payload
  const [cashierProductsRes] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/products') && res.request().method() === 'GET',
    ),
    page.getByTestId('home-card-products').click(),
  ]);
  expect(cashierProductsRes.status()).toBe(200);
  assertNoCostOrProfitKeys(
    await cashierProductsRes.json(),
    'UI GET /api/products (cashier)',
  );

  const productsTable = page.getByTestId('products-table');
  await expect(productsTable).toBeVisible();
  await expect(productsTable).not.toContainText(ar.products.colCostPrice);

  const cashierRow = page.getByTestId('product-row-HIST-SNAP-1');
  await expect(cashierRow).toContainText('15.00');
  await expect(cashierRow).not.toContainText('9.00');
  await expect(cashierRow).not.toContainText('7.00');

  // Direct API checks as cashier on list, get-by-id, and barcode lookup
  const apiListRes = await page.request.get('/api/products');
  expect(apiListRes.status()).toBe(200);
  assertNoCostOrProfitKeys(
    await apiListRes.json(),
    'GET /api/products (cashier)',
  );

  const apiGetRes = await page.request.get(`/api/products/${dbProdBefore!.id}`);
  expect(apiGetRes.status()).toBe(200);
  assertNoCostOrProfitKeys(
    await apiGetRes.json(),
    'GET /api/products/:id (cashier)',
  );

  const apiLookupRes = await page.request.get(
    `/api/products/lookup/${barcode}`,
  );
  expect(apiLookupRes.status()).toBe(200);
  assertNoCostOrProfitKeys(
    await apiLookupRes.json(),
    'GET /api/products/lookup/:barcode (cashier)',
  );
});
