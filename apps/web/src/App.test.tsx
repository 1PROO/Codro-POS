import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
import { ar, formatPiastresToEgp, parseEgpToPiastres } from './i18n/ar.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const ownerSession = {
  user: {
    id: 'u1',
    storeId: 's1',
    username: 'owner1',
    fullName: 'أحمد المالك',
    role: 'owner' as const,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  store: {
    id: 's1',
    nameAr: 'سوبر ماركت النور',
    nameEn: 'Al Nour',
  },
};

const cashierSession = {
  user: {
    id: 'u2',
    storeId: 's1',
    username: 'cashier1',
    fullName: 'كاشير أول',
    role: 'cashier' as const,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  store: {
    id: 's1',
    nameAr: 'سوبر ماركت النور',
    nameEn: null,
  },
};

describe('Codro POS Arabic RTL web app', () => {
  beforeEach(() => {
    window.history.pushState(null, '', '/');
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('formats and parses piastres without floats', () => {
    expect(formatPiastresToEgp(12550)).toBe('125.50');
    expect(formatPiastresToEgp(5)).toBe('0.05');
    expect(parseEgpToPiastres('19.99')).toBe(1999);
    expect(parseEgpToPiastres('45')).toBe(4500);
    expect(parseEgpToPiastres('12.345')).toBeNull();
    expect(parseEgpToPiastres('-5')).toBeNull();
  });

  it('renders Arabic RTL login when unauthenticated and never writes to localStorage or sessionStorage', async () => {
    const localSpy = vi.spyOn(Storage.prototype, 'setItem');
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === '/api/me') {
        return Promise.resolve(new Response(null, { status: 401 }));
      }
      if (url === '/api/auth/login') {
        return Promise.resolve(jsonResponse(ownerSession));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: ar.login.title }),
      ).toBeTruthy();
    });

    const mainEl = screen.getByRole('main');
    expect(mainEl.getAttribute('dir')).toBe('rtl');

    fireEvent.change(screen.getByLabelText(ar.login.usernameLabel), {
      target: { value: 'owner1' },
    });
    fireEvent.change(screen.getByLabelText(ar.login.passwordLabel), {
      target: { value: 'Password123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: ar.login.submit }));

    await waitFor(() => {
      expect(screen.getByText(ar.roles.owner)).toBeTruthy();
    });

    expect(localSpy).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/login',
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  it('shows Arabic 403 forbidden notice when cashier navigates directly to /users', async () => {
    window.history.pushState(null, '', '/users');

    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === '/api/me') {
        return Promise.resolve(jsonResponse(cashierSession));
      }
      if (url === '/api/users') {
        return Promise.resolve(
          jsonResponse(
            { error: { code: 'FORBIDDEN', message: 'Insufficient role' } },
            403,
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(ar.users.forbiddenTitle)).toBeTruthy();
    });
  });

  it('renders ProductsPage in RTL for owner, supports barcode Enter without premature form submit, and hides cost for cashier', async () => {
    const sampleProducts = [
      {
        id: 'p1',
        storeId: 's1',
        categoryId: null,
        sku: 'MILK-1L',
        nameAr: 'لبن كامل الدسم',
        nameEn: 'Full Fat Milk',
        description: null,
        images: [],
        slug: 'milk-1l',
        isPublished: true,
        soldBy: 'unit',
        unitType: 'piece',
        costPricePiastres: 3200,
        sellingPricePiastres: 4000,
        trackInventory: true,
        lowStockThreshold: null,
        vatRateBps: 0,
        itemCode: null,
        stockQuantity: '15.000',
        barcodes: [
          {
            id: 'b1',
            productId: 'p1',
            barcode: '6221000000011',
            packQuantity: '1.000',
            isPrimary: true,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    let capturedCreateBody: Record<string, unknown> | null = null;

    const fetchMock = vi
      .fn()
      .mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/me') {
          return Promise.resolve(jsonResponse(ownerSession));
        }
        if (
          url === '/api/products' &&
          (!init?.method || init.method === 'GET')
        ) {
          return Promise.resolve(jsonResponse({ products: sampleProducts }));
        }
        if (url === '/api/products' && init?.method === 'POST') {
          capturedCreateBody = JSON.parse(String(init.body)) as Record<
            string,
            unknown
          >;
          return Promise.resolve(
            jsonResponse(
              {
                product: {
                  ...sampleProducts[0],
                  id: 'p2',
                  sku: 'JUICE-1',
                  nameAr: 'عصير مانجو',
                  slug: 'juice-1',
                  costPricePiastres: 1050,
                  sellingPricePiastres: 1525,
                },
              },
              201,
            ),
          );
        }
        if (url === '/api/categories') {
          return Promise.resolve(jsonResponse({ categories: [] }));
        }
        if (url === '/api/store/features') {
          return Promise.resolve(
            jsonResponse({
              features: [
                {
                  featureKey: 'weighted_items',
                  enabled: false,
                  enabledAt: null,
                  enabledBy: null,
                  updatedAt: '2026-01-01T00:00:00.000Z',
                },
              ],
            }),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      });
    vi.stubGlobal('fetch', fetchMock);

    window.history.pushState(null, '', '/products');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('لبن كامل الدسم')).toBeTruthy();
    });
    expect(screen.getByRole('main').getAttribute('dir')).toBe('rtl');
    expect(screen.getByText('32.00')).toBeTruthy();
    expect(screen.getByText('40.00')).toBeTruthy();

    // Open Add Product modal
    fireEvent.click(screen.getByTestId('add-product-btn'));
    fireEvent.change(screen.getByTestId('product-sku-input'), {
      target: { value: 'JUICE-1' },
    });
    fireEvent.change(screen.getByTestId('product-name-ar-input'), {
      target: { value: 'عصير مانجو' },
    });
    fireEvent.change(screen.getByTestId('product-cost-price-input'), {
      target: { value: '10.50' },
    });
    fireEvent.change(screen.getByTestId('product-selling-price-input'), {
      target: { value: '15.25' },
    });

    // Scanning primary barcode + Enter must NOT submit form prematurely
    const barcodeInput = screen.getByTestId('product-primary-barcode-input');
    fireEvent.change(barcodeInput, { target: { value: '6229999888877' } });
    fireEvent.keyDown(barcodeInput, { key: 'Enter', code: 'Enter' });

    expect(capturedCreateBody).toBeNull();
    expect(screen.getByTestId('product-form-panel')).toBeTruthy();

    // Submit form
    fireEvent.click(screen.getByTestId('product-save-btn'));

    await waitFor(() => {
      expect(capturedCreateBody).not.toBeNull();
    });
    expect(capturedCreateBody).toMatchObject({
      sku: 'JUICE-1',
      nameAr: 'عصير مانجو',
      costPricePiastres: 1050,
      sellingPricePiastres: 1525,
      primaryBarcode: '6229999888877',
    });

    cleanup();

    // Cashier view: no cost price column and no add button
    const cashierProducts = [
      {
        id: 'p1',
        storeId: 's1',
        categoryId: null,
        sku: 'MILK-1L',
        nameAr: 'لبن كامل الدسم',
        nameEn: null,
        description: null,
        images: [],
        slug: 'milk-1l',
        isPublished: true,
        soldBy: 'unit',
        unitType: 'piece',
        sellingPricePiastres: 4000,
        trackInventory: true,
        lowStockThreshold: null,
        vatRateBps: 0,
        itemCode: null,
        stockQuantity: '15.000',
        barcodes: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url === '/api/me')
          return Promise.resolve(jsonResponse(cashierSession));
        if (url === '/api/products') {
          return Promise.resolve(jsonResponse({ products: cashierProducts }));
        }
        if (url === '/api/categories') {
          return Promise.resolve(jsonResponse({ categories: [] }));
        }
        if (url === '/api/store/features') {
          return Promise.resolve(jsonResponse({ features: [] }));
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    window.history.pushState(null, '', '/products');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('لبن كامل الدسم')).toBeTruthy();
    });
    expect(screen.queryByText(ar.products.colCostPrice)).toBeNull();
    expect(screen.queryByTestId('add-product-btn')).toBeNull();
  });

  it('renders StoreSettingsPage in RTL and toggles store feature', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/me')
          return Promise.resolve(jsonResponse(ownerSession));
        if (url === '/api/store/features' && !init?.method) {
          return Promise.resolve(
            jsonResponse({
              features: [
                {
                  featureKey: 'weighted_items',
                  enabled: false,
                  enabledAt: null,
                  enabledBy: null,
                  updatedAt: '2026-01-01T00:00:00.000Z',
                },
              ],
            }),
          );
        }
        if (
          url === '/api/store/features/weighted_items' &&
          init?.method === 'PATCH'
        ) {
          return Promise.resolve(
            jsonResponse({
              feature: {
                featureKey: 'weighted_items',
                enabled: true,
                enabledAt: '2026-01-01T00:00:00.000Z',
                enabledBy: 'u1',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            }),
          );
        }
        if (url === '/api/store/settings') {
          return Promise.resolve(
            jsonResponse({
              settings: {
                id: 'set1',
                storeId: 's1',
                allowNegativeStock: false,
                defaultLowStockThreshold: '5.000',
                maxCashierDiscountBps: 500,
                pricesIncludeVat: true,
                taxRegistrationNumber: null,
                receiptHeaderAr: null,
                receiptFooterAr: null,
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            }),
          );
        }
        if (url === '/api/categories') {
          return Promise.resolve(jsonResponse({ categories: [] }));
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      });
    vi.stubGlobal('fetch', fetchMock);

    window.history.pushState(null, '', '/settings');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('store-features-panel')).toBeTruthy();
    });
    expect(screen.getByRole('main').getAttribute('dir')).toBe('rtl');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    fireEvent.click(screen.getByTestId('feature-toggle-weighted_items'));

    await waitFor(() => {
      expect(screen.getByText(ar.settings.featureUpdatedSuccess)).toBeTruthy();
    });
  });

  it('shows disabled notice on ScaleConfigsPage when weighted_items is off and supports infer flow when enabled', async () => {
    let weightedEnabled = false;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/me')
          return Promise.resolve(jsonResponse(ownerSession));
        if (url === '/api/store/features') {
          return Promise.resolve(
            jsonResponse({
              features: [
                {
                  featureKey: 'weighted_items',
                  enabled: weightedEnabled,
                  enabledAt: null,
                  enabledBy: null,
                  updatedAt: '2026-01-01T00:00:00.000Z',
                },
              ],
            }),
          );
        }
        if (url === '/api/scale-configs/presets') {
          return Promise.resolve(jsonResponse({ presets: [] }));
        }
        if (
          url === '/api/scale-configs?includeInactive=true' &&
          (!init?.method || init.method === 'GET')
        ) {
          return Promise.resolve(jsonResponse({ scaleConfigs: [] }));
        }
        if (url === '/api/scale-configs/infer' && init?.method === 'POST') {
          return Promise.resolve(
            jsonResponse({
              config: {
                name: 'Scale 20',
                prefix: '20',
                barcodeLength: 13,
                productCodeLength: 5,
                valueType: 'weight',
                valueLength: 5,
                valueDecimals: 3,
                hasCheckDigit: true,
                isActive: true,
              },
              preview: {
                barcode: '2012345007503',
                configName: 'Scale 20',
                prefix: '20',
                productCode: '12345',
                rawValue: '750',
                valueDecimals: 3,
                valueType: 'weight',
                quantityMilli: 750,
                quantity: '0.750',
              },
            }),
          );
        }
        if (url === '/api/scale-configs' && init?.method === 'POST') {
          return Promise.resolve(
            jsonResponse(
              {
                scaleConfig: {
                  id: 'sc1',
                  storeId: 's1',
                  name: 'Scale 20',
                  prefix: '20',
                  barcodeLength: 13,
                  productCodeLength: 5,
                  valueType: 'weight',
                  valueLength: 5,
                  valueDecimals: 3,
                  hasCheckDigit: true,
                  isActive: true,
                  createdAt: '2026-01-01T00:00:00.000Z',
                  updatedAt: '2026-01-01T00:00:00.000Z',
                },
              },
              201,
            ),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    window.history.pushState(null, '', '/scale-configs');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('weighted-items-disabled-notice')).toBeTruthy();
    });
    expect(screen.getByTestId('go-to-settings-link')).toBeTruthy();

    cleanup();
    weightedEnabled = true;
    window.history.pushState(null, '', '/scale-configs');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('scale-infer-section')).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId('infer-sample-barcode'), {
      target: { value: '2012345007503' },
    });
    fireEvent.change(screen.getByTestId('infer-product-code'), {
      target: { value: '12345' },
    });
    fireEvent.change(screen.getByTestId('infer-known-value'), {
      target: { value: '0.750' },
    });
    fireEvent.click(screen.getByTestId('infer-scale-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('infer-preview')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('save-inferred-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('scale-row-20')).toBeTruthy();
    });
  });

  it('supports StockReceivePage barcode lookup and stock receiving', async () => {
    const product = {
      id: 'p1',
      storeId: 's1',
      categoryId: null,
      sku: 'TEA-250',
      nameAr: 'شاي العروسة',
      nameEn: null,
      description: null,
      images: [],
      slug: 'tea-250',
      isPublished: false,
      soldBy: 'unit',
      unitType: 'piece',
      costPricePiastres: 4000,
      sellingPricePiastres: 5000,
      trackInventory: true,
      lowStockThreshold: null,
      vatRateBps: 0,
      itemCode: null,
      stockQuantity: '10.000',
      barcodes: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/me')
          return Promise.resolve(jsonResponse(ownerSession));
        if (url === '/api/products') {
          return Promise.resolve(jsonResponse({ products: [product] }));
        }
        if (url === '/api/stock/movements') {
          return Promise.resolve(jsonResponse({ movements: [] }));
        }
        if (url === '/api/products/lookup/6221000000999') {
          return Promise.resolve(
            jsonResponse({
              kind: 'product',
              product,
              matchedBarcode: {
                id: 'b1',
                productId: 'p1',
                barcode: '6221000000999',
                packQuantity: '1.000',
                isPrimary: true,
                createdAt: '2026-01-01T00:00:00.000Z',
              },
              packQuantity: '1.000',
            }),
          );
        }
        if (url === '/api/stock/receive' && init?.method === 'POST') {
          return Promise.resolve(
            jsonResponse({
              productId: 'p1',
              quantity: '15.000',
              previousCostPricePiastres: 4000,
              newCostPricePiastres: 4033,
              movement: {
                id: 'm1',
                storeId: 's1',
                productId: 'p1',
                movementType: 'purchase',
                quantityDelta: '5.000',
                quantityBefore: '10.000',
                quantityAfter: '15.000',
                unitCostPiastres: 4100,
                referenceType: 'manual_receive',
                referenceId: 'p1',
                reason: 'توريد جديد',
                createdBy: 'u1',
                createdAt: '2026-01-01T00:00:00.000Z',
              },
            }),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    window.history.pushState(null, '', '/stock');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('stock-barcode-input')).toBeTruthy();
    });

    const scanInput = screen.getByTestId('stock-barcode-input');
    fireEvent.change(scanInput, { target: { value: '6221000000999' } });
    fireEvent.keyDown(scanInput, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('stock-selected-product-banner')).toBeTruthy();
    });
    expect(screen.getByTestId('stock-selected-product-cost').textContent).toBe(
      '40.00',
    );

    fireEvent.change(screen.getByTestId('stock-quantity-input'), {
      target: { value: '5' },
    });
    fireEvent.change(screen.getByTestId('stock-unit-cost-input'), {
      target: { value: '41.00' },
    });
    fireEvent.click(screen.getByTestId('stock-receive-submit'));

    await waitFor(() => {
      expect(screen.getByText(ar.stock.receiveSuccess)).toBeTruthy();
      expect(screen.getByTestId('stock-movements-table')).toBeTruthy();
    });
    expect(screen.getByText(ar.stock.updatedCostLabel)).toBeTruthy();
    expect(screen.getByTestId('stock-updated-cost').textContent).toBe('40.33');
    expect(screen.getByTestId('stock-selected-product-cost').textContent).toBe(
      '40.33',
    );
    expect(
      screen.getByTestId('stock-selected-product-quantity').textContent,
    ).toBe('15.000');
  });

  it('supports POS shift open, barcode scan, manual weight preview, price scale barcode, idempotent retry, and zero cost/profit for cashier', async () => {
    const cashierProducts = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        storeId: 's1',
        categoryId: null,
        sku: 'MILK-1L',
        nameAr: 'لبن كامل الدسم',
        nameEn: 'Milk',
        description: null,
        images: [],
        slug: 'milk-1l',
        isPublished: true,
        soldBy: 'unit',
        unitType: 'piece',
        sellingPricePiastres: 4000,
        trackInventory: true,
        lowStockThreshold: null,
        vatRateBps: 0,
        itemCode: null,
        stockQuantity: '20.000',
        barcodes: [
          {
            id: 'b1',
            productId: '11111111-1111-4111-8111-111111111111',
            barcode: '6221000000011',
            packQuantity: '1.000',
            isPrimary: true,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        storeId: 's1',
        categoryId: null,
        sku: 'CHEESE-KG',
        nameAr: 'جبنة رومي',
        nameEn: 'Cheese',
        description: null,
        images: [],
        slug: 'cheese-kg',
        isPublished: true,
        soldBy: 'weight',
        unitType: 'kg',
        sellingPricePiastres: 12000,
        trackInventory: true,
        lowStockThreshold: null,
        vatRateBps: 0,
        itemCode: null,
        stockQuantity: '10.000',
        barcodes: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        storeId: 's1',
        categoryId: null,
        sku: '12345',
        nameAr: 'بسطرمة بلدي',
        nameEn: 'Pastrami',
        description: null,
        images: [],
        slug: 'pastrami',
        isPublished: true,
        soldBy: 'weight',
        unitType: 'kg',
        sellingPricePiastres: 10000,
        trackInventory: true,
        lowStockThreshold: null,
        vatRateBps: 0,
        itemCode: '12345',
        stockQuantity: '8.000',
        barcodes: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    let currentShift: Record<string, unknown> | null = null;
    let openShiftPayload: Record<string, unknown> | null = null;
    const salePayloads: Array<Record<string, unknown>> = [];
    let saleAttempt = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/me') {
          return Promise.resolve(jsonResponse(cashierSession));
        }
        if (url === '/api/shifts/current') {
          return Promise.resolve(jsonResponse({ shift: currentShift }));
        }
        if (url === '/api/shifts/open' && init?.method === 'POST') {
          openShiftPayload = JSON.parse(String(init.body)) as Record<
            string,
            unknown
          >;
          currentShift = {
            id: '44444444-4444-4444-8444-444444444444',
            storeId: 's1',
            terminalId: null,
            cashierId: 'u2',
            status: 'open',
            openedAt: '2026-01-01T08:00:00.000Z',
            closedAt: null,
            openingCashPiastres: openShiftPayload.openingCashPiastres,
            notes: null,
            createdAt: '2026-01-01T08:00:00.000Z',
          };
          return Promise.resolve(jsonResponse({ shift: currentShift }, 201));
        }
        if (url === '/api/store/features') {
          return Promise.resolve(
            jsonResponse({
              features: [
                {
                  featureKey: 'weighted_items',
                  enabled: true,
                  enabledAt: '2026-01-01T00:00:00.000Z',
                  enabledBy: 'u1',
                  updatedAt: '2026-01-01T00:00:00.000Z',
                },
              ],
            }),
          );
        }
        if (url === '/api/store/settings') {
          return Promise.resolve(
            jsonResponse({
              settings: {
                id: 'set1',
                storeId: 's1',
                allowNegativeStock: false,
                defaultLowStockThreshold: '5.000',
                maxCashierDiscountBps: 0,
                pricesIncludeVat: true,
                taxRegistrationNumber: null,
                receiptHeaderAr: 'أهلاً بكم في سوبر ماركت النور',
                receiptFooterAr: 'شكراً لتسوقكم معنا',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            }),
          );
        }
        if (url === '/api/products') {
          return Promise.resolve(jsonResponse({ products: cashierProducts }));
        }
        if (url === '/api/products/lookup/6221000000011') {
          return Promise.resolve(
            jsonResponse({
              kind: 'product',
              product: cashierProducts[0],
              matchedBarcode: cashierProducts[0]!.barcodes[0],
              packQuantity: '1.000',
            }),
          );
        }
        if (url === '/api/products/lookup/2112345004550') {
          return Promise.resolve(
            jsonResponse({
              kind: 'scale',
              product: cashierProducts[2],
              scaleConfig: {
                id: 'sc1',
                storeId: 's1',
                name: 'Price Scale',
                prefix: '21',
                barcodeLength: 13,
                productCodeLength: 5,
                valueType: 'price',
                valueLength: 5,
                valueDecimals: 2,
                hasCheckDigit: true,
                isActive: true,
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
              parsed: {
                barcode: '2112345004550',
                configName: 'Price Scale',
                prefix: '21',
                productCode: '12345',
                rawValue: '455',
                valueDecimals: 2,
                valueType: 'price',
                pricePiastres: 4550,
              },
            }),
          );
        }
        if (url === '/api/sales' && init?.method === 'POST') {
          saleAttempt += 1;
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          salePayloads.push(body);
          if (saleAttempt === 1) {
            return Promise.resolve(
              jsonResponse(
                {
                  error: { code: 'INTERNAL_ERROR', message: 'Temporary error' },
                },
                500,
              ),
            );
          }
          const invoiceNumber = saleAttempt === 2 ? 101 : 102;
          const totalPiastres = saleAttempt === 2 ? 16570 : 4000;
          return Promise.resolve(
            jsonResponse(
              {
                sale: {
                  id: `55555555-5555-4555-8555-55555555550${invoiceNumber}`,
                  storeId: 's1',
                  shiftId: '44444444-4444-4444-8444-444444444444',
                  terminalId: null,
                  cashierId: 'u2',
                  invoiceNumber,
                  idempotencyKey: String(body.idempotencyKey),
                  status: 'completed',
                  paymentMethod: 'cash',
                  subtotalPiastres: totalPiastres,
                  discountPiastres: 0,
                  vatTotalPiastres: 0,
                  totalPiastres,
                  paidPiastres: totalPiastres,
                  changePiastres: 0,
                  voidedBy: null,
                  voidedAt: null,
                  voidReason: null,
                  createdAt: '2026-01-01T09:00:00.000Z',
                  payments: [
                    {
                      id: '66666666-6666-4666-8666-666666666666',
                      saleId: `55555555-5555-4555-8555-55555555550${invoiceNumber}`,
                      method: 'cash',
                      amountPiastres: totalPiastres,
                      reference: null,
                      createdAt: '2026-01-01T09:00:00.000Z',
                    },
                  ],
                  items: [
                    {
                      id: '77777777-7777-4777-8777-777777777777',
                      saleId: `55555555-5555-4555-8555-55555555550${invoiceNumber}`,
                      productId: cashierProducts[0]!.id,
                      productNameSnapshotAr: 'لبن كامل الدسم',
                      barcodeSnapshot: '6221000000011',
                      quantity: saleAttempt === 2 ? '2.000' : '1.000',
                      unitPricePiastres: 4000,
                      discountPiastres: 0,
                      vatRateBps: 0,
                      vatAmountPiastres: 0,
                      lineTotalPiastres: saleAttempt === 2 ? 8000 : 4000,
                      createdAt: '2026-01-01T09:00:00.000Z',
                    },
                  ],
                },
                idempotentReplay: false,
              },
              201,
            ),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    const { container } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('nav-pos')).toBeTruthy();
      expect(screen.getByTestId('home-card-pos')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('home-card-pos'));

    await waitFor(() => {
      expect(screen.getByTestId('open-shift-form')).toBeTruthy();
    });
    expect(screen.getByRole('main').getAttribute('dir')).toBe('rtl');
    expect(
      (screen.getByTestId('shift-opening-cash-input') as HTMLInputElement)
        .value,
    ).toBe('0.00');

    fireEvent.change(screen.getByTestId('shift-opening-cash-input'), {
      target: { value: '500.00' },
    });
    fireEvent.click(screen.getByTestId('open-shift-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('pos-barcode-input')).toBeTruthy();
    });
    expect(openShiftPayload).toEqual({ openingCashPiastres: 50000 });

    // Cashier with maxCashierDiscountBps=0 sees disabled discount input + notice
    expect(
      (screen.getByTestId('pos-cart-discount-input') as HTMLInputElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByTestId('pos-discount-disabled-notice')).toBeTruthy();

    // Scan unit product twice (Enter + button)
    const barcodeInput = screen.getByTestId('pos-barcode-input');
    fireEvent.change(barcodeInput, { target: { value: '6221000000011' } });
    fireEvent.keyDown(barcodeInput, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('pos-cart-table')).toBeTruthy();
    });

    fireEvent.change(barcodeInput, { target: { value: '6221000000011' } });
    fireEvent.click(screen.getByTestId('pos-barcode-submit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('pos-line-qty-0').textContent).toBe('2');
    });
    expect(screen.getByTestId('pos-line-total-0').textContent).toBe('80.00');

    // Pick weighted product manually -> opens weight modal with exact preview
    fireEvent.change(screen.getByTestId('pos-add-product-select'), {
      target: { value: cashierProducts[1]!.id },
    });
    fireEvent.click(screen.getByTestId('pos-add-selected-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('pos-weight-modal')).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId('pos-manual-weight-input'), {
      target: { value: '0.335' },
    });
    expect(
      screen.getByTestId('pos-weight-preview-total').textContent,
    ).toContain('40.20');
    fireEvent.click(screen.getByTestId('pos-weight-confirm'));

    await waitFor(() => {
      expect(screen.queryByTestId('pos-weight-modal')).toBeNull();
    });
    expect(screen.getByTestId('pos-line-total-1').textContent).toBe('40.20');

    // Scan price-type scale barcode -> derived weight 0.455 & exact price 45.50
    fireEvent.change(barcodeInput, { target: { value: '2112345004550' } });
    fireEvent.keyDown(barcodeInput, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('pos-line-total-2').textContent).toBe('45.50');
    });
    expect(screen.getByTestId('pos-line-qty-2').textContent).toContain('0.455');
    expect(screen.getByTestId('pos-total-display').textContent).toContain(
      '165.70',
    );

    // Exact cash & submit -> first attempt fails -> retry reuses exact idempotencyKey
    fireEvent.click(screen.getByTestId('pos-exact-cash-btn'));
    fireEvent.click(screen.getByTestId('pos-pay-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('pos-error-alert')).toBeTruthy();
    });
    expect(salePayloads).toHaveLength(1);

    fireEvent.click(screen.getByTestId('pos-pay-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('pos-receipt-card')).toBeTruthy();
    });
    expect(salePayloads).toHaveLength(2);
    expect(salePayloads[1]!.idempotencyKey).toBe(
      salePayloads[0]!.idempotencyKey,
    );
    expect(screen.getByTestId('pos-receipt-invoice-number').textContent).toBe(
      '#101',
    );
    expect(screen.getByTestId('pos-receipt-total').textContent).toContain(
      '165.70',
    );

    // Zero cost or profit rendered for cashier
    expect(screen.queryByTestId('pos-receipt-manager-summary')).toBeNull();
    expect(container.textContent).not.toContain('مجمل الربح');
    expect(container.textContent).not.toContain('التكلفة');

    // Reset for a new sale generates a fresh idempotencyKey
    fireEvent.click(screen.getByTestId('pos-new-sale-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pos-cart-empty')).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId('pos-barcode-input'), {
      target: { value: '6221000000011' },
    });
    fireEvent.keyDown(screen.getByTestId('pos-barcode-input'), {
      key: 'Enter',
      code: 'Enter',
    });
    await waitFor(() => {
      expect(screen.getByTestId('pos-cart-table')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('pos-exact-cash-btn'));
    fireEvent.click(screen.getByTestId('pos-pay-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('pos-receipt-card')).toBeTruthy();
    });
    expect(salePayloads).toHaveLength(3);
    expect(salePayloads[2]!.idempotencyKey).not.toBe(
      salePayloads[1]!.idempotencyKey,
    );
  });

  it('allows manager cart discount even when cashier limit is 0, enforces weighted_items off, and labels manager gross profit', async () => {
    const managerSession = {
      ...ownerSession,
      user: {
        ...ownerSession.user,
        id: 'u3',
        username: 'manager1',
        fullName: 'مدير المتجر',
        role: 'manager' as const,
      },
    };

    const managerProducts = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        storeId: 's1',
        categoryId: null,
        sku: 'TEA-1',
        nameAr: 'شاي فاخر',
        nameEn: null,
        description: null,
        images: [],
        slug: 'tea-1',
        isPublished: true,
        soldBy: 'unit',
        unitType: 'piece',
        costPricePiastres: 6000,
        sellingPricePiastres: 10000,
        trackInventory: true,
        lowStockThreshold: null,
        vatRateBps: 0,
        itemCode: null,
        stockQuantity: '10.000',
        barcodes: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        storeId: 's1',
        categoryId: null,
        sku: 'OLIVE-KG',
        nameAr: 'زيتون أسود',
        nameEn: null,
        description: null,
        images: [],
        slug: 'olive-kg',
        isPublished: true,
        soldBy: 'weight',
        unitType: 'kg',
        costPricePiastres: 8000,
        sellingPricePiastres: 12000,
        trackInventory: true,
        lowStockThreshold: null,
        vatRateBps: 0,
        itemCode: null,
        stockQuantity: '5.000',
        barcodes: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const openShiftDto = {
      id: '44444444-4444-4444-8444-444444444444',
      storeId: 's1',
      terminalId: null,
      cashierId: 'u3',
      status: 'open',
      openedAt: '2026-01-01T08:00:00.000Z',
      closedAt: null,
      openingCashPiastres: 10000,
      notes: null,
      createdAt: '2026-01-01T08:00:00.000Z',
    };

    const managerSaleDto = {
      id: '88888888-8888-4888-8888-888888888888',
      storeId: 's1',
      shiftId: openShiftDto.id,
      terminalId: null,
      cashierId: 'u3',
      invoiceNumber: 205,
      idempotencyKey: 'k-mgr',
      status: 'completed',
      paymentMethod: 'mixed',
      subtotalPiastres: 10000,
      discountPiastres: 1000,
      vatTotalPiastres: 0,
      totalPiastres: 9000,
      paidPiastres: 9000,
      changePiastres: 0,
      totalCostPiastres: 6000,
      grossProfitPiastres: 3000,
      voidedBy: null,
      voidedAt: null,
      voidReason: null,
      createdAt: '2026-01-01T10:00:00.000Z',
      payments: [
        {
          id: 'p-cash',
          saleId: '88888888-8888-4888-8888-888888888888',
          method: 'cash',
          amountPiastres: 5000,
          reference: null,
          createdAt: '2026-01-01T10:00:00.000Z',
        },
        {
          id: 'p-card',
          saleId: '88888888-8888-4888-8888-888888888888',
          method: 'card',
          amountPiastres: 4000,
          reference: 'AUTH-77',
          createdAt: '2026-01-01T10:00:00.000Z',
        },
      ],
      items: [
        {
          id: 'i-1',
          saleId: '88888888-8888-4888-8888-888888888888',
          productId: managerProducts[0]!.id,
          productNameSnapshotAr: 'شاي فاخر',
          barcodeSnapshot: null,
          quantity: '1.000',
          unitPricePiastres: 10000,
          unitCostPiastres: 6000,
          discountPiastres: 0,
          vatRateBps: 0,
          vatAmountPiastres: 0,
          lineTotalPiastres: 10000,
          lineCostPiastres: 6000,
          lineProfitPiastres: 4000,
          createdAt: '2026-01-01T10:00:00.000Z',
        },
      ],
    };

    let capturedSaleBody: Record<string, unknown> | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/me')
          return Promise.resolve(jsonResponse(managerSession));
        if (url === '/api/shifts/current') {
          return Promise.resolve(jsonResponse({ shift: openShiftDto }));
        }
        if (url === '/api/store/features') {
          return Promise.resolve(
            jsonResponse({
              features: [
                {
                  featureKey: 'weighted_items',
                  enabled: false,
                  enabledAt: null,
                  enabledBy: null,
                  updatedAt: '2026-01-01T00:00:00.000Z',
                },
              ],
            }),
          );
        }
        if (url === '/api/store/settings') {
          return Promise.resolve(
            jsonResponse({
              settings: {
                id: 'set1',
                storeId: 's1',
                allowNegativeStock: false,
                defaultLowStockThreshold: '5.000',
                maxCashierDiscountBps: 0,
                pricesIncludeVat: true,
                taxRegistrationNumber: null,
                receiptHeaderAr: null,
                receiptFooterAr: null,
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            }),
          );
        }
        if (url === '/api/products') {
          return Promise.resolve(jsonResponse({ products: managerProducts }));
        }
        if (url === '/api/sales' && init?.method === 'POST') {
          capturedSaleBody = JSON.parse(String(init.body)) as Record<
            string,
            unknown
          >;
          return Promise.resolve(
            jsonResponse(
              {
                sale: {
                  ...managerSaleDto,
                  idempotencyKey: String(capturedSaleBody.idempotencyKey),
                },
                idempotentReplay: false,
              },
              201,
            ),
          );
        }
        if (url.startsWith('/api/sales?')) {
          return Promise.resolve(jsonResponse({ sales: [managerSaleDto] }));
        }
        if (url === `/api/sales/${managerSaleDto.id}`) {
          return Promise.resolve(jsonResponse({ sale: managerSaleDto }));
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    window.history.pushState(null, '', '/pos');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('pos-cart-discount-input')).toBeTruthy();
    });

    // Manager discount input is enabled even when maxCashierDiscountBps === 0
    expect(
      (screen.getByTestId('pos-cart-discount-input') as HTMLInputElement)
        .disabled,
    ).toBe(false);
    expect(screen.queryByTestId('pos-discount-disabled-notice')).toBeNull();

    // Selecting a weighted product when weighted_items is OFF shows clear Arabic error
    fireEvent.change(screen.getByTestId('pos-add-product-select'), {
      target: { value: managerProducts[1]!.id },
    });
    fireEvent.click(screen.getByTestId('pos-add-selected-btn'));
    expect(screen.getByTestId('pos-error-alert').textContent).toBe(
      ar.pos.weightedDisabledError,
    );
    expect(screen.queryByTestId('pos-weight-modal')).toBeNull();

    // Add unit item, apply 10.00 discount, pay mixed 50 cash + 40 card
    fireEvent.change(screen.getByTestId('pos-add-product-select'), {
      target: { value: managerProducts[0]!.id },
    });
    fireEvent.click(screen.getByTestId('pos-add-selected-btn'));

    fireEvent.change(screen.getByTestId('pos-cart-discount-input'), {
      target: { value: '10.00' },
    });
    expect(screen.getByTestId('pos-total-display').textContent).toContain(
      '90.00',
    );

    fireEvent.change(screen.getByTestId('pos-payment-method'), {
      target: { value: 'mixed' },
    });
    fireEvent.change(screen.getByTestId('pos-cash-amount-input'), {
      target: { value: '50.00' },
    });
    fireEvent.change(screen.getByTestId('pos-card-amount-input'), {
      target: { value: '40.00' },
    });
    fireEvent.change(screen.getByTestId('pos-card-ref-input'), {
      target: { value: 'AUTH-77' },
    });

    fireEvent.click(screen.getByTestId('pos-pay-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('pos-receipt-card')).toBeTruthy();
    });
    expect(capturedSaleBody).toMatchObject({
      cartDiscountPiastres: 1000,
      payments: [
        { method: 'cash', amountPiastres: 5000 },
        { method: 'card', amountPiastres: 4000, reference: 'AUTH-77' },
      ],
    });
    expect(
      screen.getByTestId('pos-receipt-manager-summary').textContent,
    ).toContain(ar.pos.grossProfitDisclaimer);
    expect(
      screen.getByTestId('pos-receipt-manager-summary').textContent,
    ).toContain('30.00');

    // Return to checkout and inspect shift sales via listSales + getSale
    fireEvent.click(screen.getByTestId('pos-new-sale-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pos-load-shift-sales-btn')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('pos-load-shift-sales-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pos-shift-sales-table')).toBeTruthy();
    });
    fireEvent.click(screen.getByText(ar.pos.viewReceiptBtn));
    await waitFor(() => {
      expect(screen.getByTestId('pos-receipt-card')).toBeTruthy();
    });
    expect(screen.getByTestId('pos-receipt-invoice-number').textContent).toBe(
      '#205',
    );
  });

  it('handles pack barcode quantity math, global HID barcode scanner burst, and prevents duplicate in-flight sale submissions on rapid double-click', async () => {
    const packProduct = {
      id: '11111111-1111-4111-8111-111111111111',
      storeId: 's1',
      categoryId: null,
      sku: 'WATER-PACK',
      nameAr: 'كرتونة مياه',
      nameEn: null,
      description: null,
      images: [],
      slug: 'water-pack',
      isPublished: true,
      soldBy: 'unit',
      unitType: 'piece',
      sellingPricePiastres: 1500,
      trackInventory: true,
      lowStockThreshold: null,
      vatRateBps: 0,
      itemCode: null,
      stockQuantity: '50.000',
      barcodes: [
        {
          id: 'b-pack',
          productId: '11111111-1111-4111-8111-111111111111',
          barcode: '6221000000777',
          packQuantity: '6.000',
          isPrimary: false,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const openShiftDto = {
      id: '44444444-4444-4444-8444-444444444444',
      storeId: 's1',
      terminalId: null,
      cashierId: 'u2',
      status: 'open',
      openedAt: '2026-01-01T08:00:00.000Z',
      closedAt: null,
      openingCashPiastres: 0,
      notes: null,
      createdAt: '2026-01-01T08:00:00.000Z',
    };

    let resolveSale!: (value: Response) => void;
    const saleCalls: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/me')
          return Promise.resolve(jsonResponse(cashierSession));
        if (url === '/api/shifts/current') {
          return Promise.resolve(jsonResponse({ shift: openShiftDto }));
        }
        if (url === '/api/store/features') {
          return Promise.resolve(jsonResponse({ features: [] }));
        }
        if (url === '/api/store/settings') {
          return Promise.resolve(
            jsonResponse({
              settings: {
                id: 'set1',
                storeId: 's1',
                allowNegativeStock: false,
                defaultLowStockThreshold: '5.000',
                maxCashierDiscountBps: 500,
                pricesIncludeVat: true,
                taxRegistrationNumber: null,
                receiptHeaderAr: null,
                receiptFooterAr: null,
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            }),
          );
        }
        if (url === '/api/products') {
          return Promise.resolve(jsonResponse({ products: [packProduct] }));
        }
        if (url === '/api/products/lookup/6221000000777') {
          return Promise.resolve(
            jsonResponse({
              kind: 'product',
              product: packProduct,
              matchedBarcode: packProduct.barcodes[0],
              packQuantity: '6.000',
            }),
          );
        }
        if (url === '/api/sales' && init?.method === 'POST') {
          saleCalls.push(
            JSON.parse(String(init.body)) as Record<string, unknown>,
          );
          return new Promise<Response>((resolve) => {
            resolveSale = resolve;
          });
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    window.history.pushState(null, '', '/pos');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('pos-barcode-input')).toBeTruthy();
    });

    // Global HID wedge scan burst outside input fields
    for (const ch of '6221000000777') {
      fireEvent.keyDown(document.body, { key: ch });
    }
    fireEvent.keyDown(document.body, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('pos-cart-table')).toBeTruthy();
    });
    // 1 scan of 6-pack at 15.00 per piece = 90.00
    expect(screen.getByTestId('pos-line-qty-0').textContent).toBe('1');
    expect(screen.getByTestId('pos-line-total-0').textContent).toBe('90.00');

    // Increment pack scans to 2 -> 180.00
    fireEvent.click(screen.getByTestId('pos-inc-qty-0'));
    expect(screen.getByTestId('pos-line-qty-0').textContent).toBe('2');
    expect(screen.getByTestId('pos-total-display').textContent).toContain(
      '180.00',
    );

    fireEvent.click(screen.getByTestId('pos-exact-cash-btn'));
    const payBtn = screen.getByTestId('pos-pay-btn');
    fireEvent.click(payBtn);
    fireEvent.click(payBtn);

    expect(saleCalls).toHaveLength(1);
    expect(saleCalls[0]).toMatchObject({
      items: [
        {
          productId: packProduct.id,
          quantity: '2',
          barcode: '6221000000777',
        },
      ],
      payments: [{ method: 'cash', amountPiastres: 18000 }],
    });

    resolveSale(
      jsonResponse(
        {
          sale: {
            id: '99999999-9999-4999-8999-999999999999',
            storeId: 's1',
            shiftId: openShiftDto.id,
            terminalId: null,
            cashierId: 'u2',
            invoiceNumber: 301,
            idempotencyKey: String(saleCalls[0]!.idempotencyKey),
            status: 'completed',
            paymentMethod: 'cash',
            subtotalPiastres: 18000,
            discountPiastres: 0,
            vatTotalPiastres: 0,
            totalPiastres: 18000,
            paidPiastres: 18000,
            changePiastres: 0,
            voidedBy: null,
            voidedAt: null,
            voidReason: null,
            createdAt: '2026-01-01T11:00:00.000Z',
            payments: [],
            items: [],
          },
          idempotentReplay: false,
        },
        201,
      ),
    );

    await waitFor(() => {
      expect(screen.getByTestId('pos-receipt-card')).toBeTruthy();
    });
    expect(screen.getByTestId('pos-receipt-invoice-number').textContent).toBe(
      '#301',
    );
  });
});
