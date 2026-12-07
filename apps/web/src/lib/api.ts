import type {
  AddProductBarcodeRequest,
  ApiErrorCode,
  ApiErrorResponse,
  BarcodeLookupResponse,
  CategoryDto,
  CreateCategoryRequest,
  CreateProductRequest,
  CreateSaleRequest,
  CreateSaleResponse,
  CreateScaleConfigRequest,
  CreateUserRequest,
  GetCurrentShiftResponse,
  GetSaleResponse,
  ImportCsvRequest,
  ImportCsvResponse,
  InferScaleConfigRequest,
  InferScaleConfigResponse,
  ListSalesQuery,
  ListSalesResponse,
  LoginRequest,
  MeResponse,
  OpenShiftRequest,
  OpenShiftResponse,
  ProductBarcodeDto,
  ProductCashierDto,
  ProductManagerDto,
  ReceiveStockRequest,
  ReceiveStockResponse,
  SafeUser,
  ScaleBarcodeConfigLike,
  ScaleConfigDto,
  StockMovementDto,
  StoreFeatureDto,
  StoreFeatureKey,
  StoreSettingsDto,
  UpdateCategoryRequest,
  UpdateProductRequest,
  UpdateScaleConfigRequest,
  UpdateStoreFeatureRequest,
  UpdateStoreSettingsRequest,
  UpdateUserRequest,
} from '@codro/shared';
import { ar } from '../i18n/ar.ts';

export type ProductDto = ProductCashierDto | ProductManagerDto;

export interface ListProductsParams {
  search?: string;
  categoryId?: string;
  isPublished?: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode | 'UNKNOWN';
  readonly retryAfterSeconds: number | undefined;

  constructor(
    status: number,
    code: ApiErrorCode | 'UNKNOWN',
    message: string,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function formatApiErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const base =
      err.code !== 'UNKNOWN' && err.code in ar.errors
        ? ar.errors[err.code]
        : ar.errors.INTERNAL_ERROR;
    if (err.retryAfterSeconds !== undefined) {
      return `${base} (${ar.errors.retryAfterPrefix} ${err.retryAfterSeconds})`;
    }
    return base;
  }
  return ar.errors.network;
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });

  if (!response.ok) {
    let code: ApiErrorCode | 'UNKNOWN' = 'UNKNOWN';
    let message = `HTTP ${response.status}`;
    let retryAfterSeconds: number | undefined;

    const retryHeader = response.headers.get('retry-after');
    if (retryHeader) {
      const parsedRetry = Number(retryHeader);
      if (Number.isFinite(parsedRetry) && parsedRetry > 0) {
        retryAfterSeconds = parsedRetry;
      }
    }

    try {
      const errBody = (await response.json()) as Partial<ApiErrorResponse>;
      if (errBody.error?.code) {
        code = errBody.error.code;
        message = errBody.error.message ?? message;
      }
      if (
        retryAfterSeconds === undefined &&
        typeof errBody.error?.details === 'object' &&
        errBody.error.details !== null
      ) {
        const d = errBody.error.details as { retryAfterSeconds?: unknown };
        if (typeof d.retryAfterSeconds === 'number') {
          retryAfterSeconds = d.retryAfterSeconds;
        }
      }
    } catch {
      // Ignore non-JSON error body
    }

    throw new ApiError(response.status, code, message, retryAfterSeconds);
  }

  if (response.status === 204) {
    return { ok: true } as T;
  }

  return (await response.json()) as T;
}

// --- Auth & Users ---

export function fetchMe(): Promise<MeResponse> {
  return requestJson<MeResponse>('/api/me');
}

export function login(payload: LoginRequest): Promise<MeResponse> {
  return requestJson<MeResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function logout(): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>('/api/auth/logout', {
    method: 'POST',
  });
}

export function listUsers(): Promise<{ users: SafeUser[] }> {
  return requestJson<{ users: SafeUser[] }>('/api/users');
}

export function createUser(
  payload: CreateUserRequest,
): Promise<{ user: SafeUser }> {
  return requestJson<{ user: SafeUser }>('/api/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateUser(
  id: string,
  payload: UpdateUserRequest,
): Promise<{ user: SafeUser }> {
  return requestJson<{ user: SafeUser }>(
    `/api/users/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

// --- Store Features & Settings ---

export function listStoreFeatures(): Promise<{ features: StoreFeatureDto[] }> {
  return requestJson<{ features: StoreFeatureDto[] }>('/api/store/features');
}

export function updateStoreFeature(
  key: StoreFeatureKey,
  payload: UpdateStoreFeatureRequest,
): Promise<{ feature: StoreFeatureDto }> {
  return requestJson<{ feature: StoreFeatureDto }>(
    `/api/store/features/${encodeURIComponent(key)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export function getStoreSettings(): Promise<{ settings: StoreSettingsDto }> {
  return requestJson<{ settings: StoreSettingsDto }>('/api/store/settings');
}

export function updateStoreSettings(
  payload: UpdateStoreSettingsRequest,
): Promise<{ settings: StoreSettingsDto }> {
  return requestJson<{ settings: StoreSettingsDto }>('/api/store/settings', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

// --- Categories ---

export function listCategories(): Promise<{ categories: CategoryDto[] }> {
  return requestJson<{ categories: CategoryDto[] }>('/api/categories');
}

export function createCategory(
  payload: CreateCategoryRequest,
): Promise<{ category: CategoryDto }> {
  return requestJson<{ category: CategoryDto }>('/api/categories', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateCategory(
  id: string,
  payload: UpdateCategoryRequest,
): Promise<{ category: CategoryDto }> {
  return requestJson<{ category: CategoryDto }>(
    `/api/categories/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export function deleteCategory(id: string): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>(
    `/api/categories/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
}

// --- Products & Barcodes ---

export function listProducts(
  params?: ListProductsParams,
): Promise<{ products: ProductDto[] }> {
  const qs = new URLSearchParams();
  if (params?.search) {
    qs.set('q', params.search);
  }
  if (params?.categoryId) {
    qs.set('categoryId', params.categoryId);
  }
  if (params?.isPublished !== undefined) {
    qs.set('publishedOnly', params.isPublished ? 'true' : 'false');
  }
  const queryString = qs.toString();
  const url = queryString ? `/api/products?${queryString}` : '/api/products';
  return requestJson<{ products: ProductDto[] }>(url);
}

export function getProduct(id: string): Promise<{ product: ProductDto }> {
  return requestJson<{ product: ProductDto }>(
    `/api/products/${encodeURIComponent(id)}`,
  );
}

export function lookupBarcode(barcode: string): Promise<BarcodeLookupResponse> {
  return requestJson<BarcodeLookupResponse>(
    `/api/products/lookup/${encodeURIComponent(barcode)}`,
  );
}

export function createProduct(
  payload: CreateProductRequest,
): Promise<{ product: ProductManagerDto }> {
  return requestJson<{ product: ProductManagerDto }>('/api/products', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateProduct(
  id: string,
  payload: UpdateProductRequest,
): Promise<{ product: ProductManagerDto }> {
  return requestJson<{ product: ProductManagerDto }>(
    `/api/products/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export function deleteProduct(id: string): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>(`/api/products/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function addProductBarcode(
  productId: string,
  payload: AddProductBarcodeRequest,
): Promise<{ barcode: ProductBarcodeDto }> {
  return requestJson<{ barcode: ProductBarcodeDto }>(
    `/api/products/${encodeURIComponent(productId)}/barcodes`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function deleteProductBarcode(
  productId: string,
  barcodeId: string,
): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>(
    `/api/products/${encodeURIComponent(productId)}/barcodes/${encodeURIComponent(barcodeId)}`,
    {
      method: 'DELETE',
    },
  );
}

export function importProductsCsv(
  payload: ImportCsvRequest,
): Promise<ImportCsvResponse> {
  return requestJson<ImportCsvResponse>('/api/products/import-csv', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- Scale Configs ---

export function getScalePresets(): Promise<{
  presets: ScaleBarcodeConfigLike[];
}> {
  return requestJson<{ presets: ScaleBarcodeConfigLike[] }>(
    '/api/scale-configs/presets',
  );
}

export function listScaleConfigs(
  includeInactive = true,
): Promise<{ scaleConfigs: ScaleConfigDto[] }> {
  const url = includeInactive
    ? '/api/scale-configs?includeInactive=true'
    : '/api/scale-configs';
  return requestJson<{ scaleConfigs: ScaleConfigDto[] }>(url);
}

export function createScaleConfig(
  payload: CreateScaleConfigRequest,
): Promise<{ scaleConfig: ScaleConfigDto }> {
  return requestJson<{ scaleConfig: ScaleConfigDto }>('/api/scale-configs', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function inferScaleConfig(
  payload: InferScaleConfigRequest,
): Promise<InferScaleConfigResponse> {
  return requestJson<InferScaleConfigResponse>('/api/scale-configs/infer', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateScaleConfig(
  id: string,
  payload: UpdateScaleConfigRequest,
): Promise<{ scaleConfig: ScaleConfigDto }> {
  return requestJson<{ scaleConfig: ScaleConfigDto }>(
    `/api/scale-configs/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export function deleteScaleConfig(id: string): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>(
    `/api/scale-configs/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
}

// --- Stock Receiving & Movements ---

export function receiveStock(
  payload: ReceiveStockRequest,
): Promise<ReceiveStockResponse> {
  return requestJson<ReceiveStockResponse>('/api/stock/receive', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function listStockMovements(
  productId?: string,
): Promise<{ movements: StockMovementDto[] }> {
  const url = productId
    ? `/api/stock/movements?${new URLSearchParams({ productId }).toString()}`
    : '/api/stock/movements';
  return requestJson<{ movements: StockMovementDto[] }>(url);
}

// --- Shifts & Sales ---

export function getCurrentShift(): Promise<GetCurrentShiftResponse> {
  return requestJson<GetCurrentShiftResponse>('/api/shifts/current');
}

export function openShift(
  payload: OpenShiftRequest,
): Promise<OpenShiftResponse> {
  return requestJson<OpenShiftResponse>('/api/shifts/open', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function createSale(
  payload: CreateSaleRequest,
): Promise<CreateSaleResponse> {
  return requestJson<CreateSaleResponse>('/api/sales', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function listSales(params?: ListSalesQuery): Promise<ListSalesResponse> {
  const qs = new URLSearchParams();
  if (params?.shiftId !== undefined) {
    qs.set('shiftId', params.shiftId);
  }
  if (params?.limit !== undefined) {
    qs.set('limit', String(params.limit));
  }
  const queryString = qs.toString();
  const url = queryString ? `/api/sales?${queryString}` : '/api/sales';
  return requestJson<ListSalesResponse>(url);
}

export function getSale(id: string): Promise<GetSaleResponse> {
  return requestJson<GetSaleResponse>(`/api/sales/${encodeURIComponent(id)}`);
}
