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
});
