import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  isValidQuantityString,
  parseQuantityToMilli,
  slugSchema,
  type BarcodeLookupResponse,
  type CategoryDto,
  type ImportCsvResponse,
  type MeResponse,
  type ProductManagerDto,
  type ProductSoldBy,
  type ProductUnitType,
} from '@codro/shared';
import { ar, formatPiastresToEgp, parseEgpToPiastres } from '../i18n/ar.ts';
import {
  ApiError,
  addProductBarcode,
  createProduct,
  deleteProduct,
  deleteProductBarcode,
  formatApiErrorMessage,
  importProductsCsv,
  listCategories,
  listProducts,
  listStoreFeatures,
  lookupBarcode,
  updateProduct,
  type ListProductsParams,
  type ProductDto,
} from '../lib/api.ts';
import {
  createBarcodeInputKeyDownHandler,
  useBarcodeScanner,
} from '../lib/scanner.ts';

interface ProductsPageProps {
  session: MeResponse;
  onNavigate: (
    path:
      '/' | '/users' | '/products' | '/scale-configs' | '/stock' | '/settings',
  ) => void;
  onLogout: () => void;
  onUnauthorized: () => void;
}

function hasCostPrice(product: ProductDto): product is ProductManagerDto {
  return 'costPricePiastres' in product;
}

function suggestSlugFromText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function ProductsPage({
  session,
  onNavigate,
  onLogout,
  onUnauthorized,
}: ProductsPageProps) {
  const isOwner = session.user.role === 'owner';
  const isManagerOrOwner =
    session.user.role === 'owner' || session.user.role === 'manager';

  const [products, setProducts] = useState<ProductDto[]>([]);
  const [categories, setCategories] = useState<CategoryDto[]>([]);
  const [weightedItemsEnabled, setWeightedItemsEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [lookupResult, setLookupResult] =
    useState<BarcodeLookupResponse | null>(null);

  // Add / Edit Product modal state
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductDto | null>(null);
  const [sku, setSku] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [slug, setSlug] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [primaryBarcode, setPrimaryBarcode] = useState('');
  const [packQuantity, setPackQuantity] = useState('1.000');
  const [soldBy, setSoldBy] = useState<ProductSoldBy>('unit');
  const [unitType, setUnitType] = useState<ProductUnitType>('piece');
  const [costPriceEgp, setCostPriceEgp] = useState('0.00');
  const [sellingPriceEgp, setSellingPriceEgp] = useState('0.00');
  const [initialStock, setInitialStock] = useState('0.000');
  const [lowStockThreshold, setLowStockThreshold] = useState('');
  const [vatRateBps, setVatRateBps] = useState('0');
  const [itemCode, setItemCode] = useState('');
  const [isPublished, setIsPublished] = useState(false);
  const [savingProduct, setSavingProduct] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Extra barcodes manager (in edit mode)
  const [extraBarcode, setExtraBarcode] = useState('');
  const [extraPackQty, setExtraPackQty] = useState('1.000');
  const [extraIsPrimary, setExtraIsPrimary] = useState(false);
  const [addingBarcode, setAddingBarcode] = useState(false);

  // CSV Import modal state
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [importingCsv, setImportingCsv] = useState(false);
  const [csvError, setCsvError] = useState<string | null>(null);
  const [csvResult, setCsvResult] = useState<ImportCsvResponse | null>(null);

  const categoryMap = useMemo(() => {
    const map = new Map<string, CategoryDto>();
    for (const c of categories) {
      map.set(c.id, c);
    }
    return map;
  }, [categories]);

  const loadProducts = useCallback(
    async (searchValue: string, catId: string) => {
      const params: ListProductsParams = {};
      if (searchValue.trim()) {
        params.search = searchValue.trim();
      }
      if (catId) {
        params.categoryId = catId;
      }
      const res = await listProducts(params);
      setProducts(res.products);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([listProducts(), listCategories(), listStoreFeatures()])
      .then(([prodRes, catRes, featRes]) => {
        if (cancelled) return;
        if (prodRes.status === 'rejected') {
          const reason = prodRes.reason;
          if (reason instanceof ApiError && reason.status === 401) {
            onUnauthorized();
            return;
          }
          setError(formatApiErrorMessage(reason));
          return;
        }
        setProducts(prodRes.value.products);

        if (catRes.status === 'fulfilled') {
          setCategories(catRes.value.categories);
        } else if (
          catRes.reason instanceof ApiError &&
          catRes.reason.status === 401
        ) {
          onUnauthorized();
          return;
        }

        if (featRes.status === 'fulfilled') {
          const weighted = featRes.value.features.find(
            (f) => f.featureKey === 'weighted_items',
          );
          setWeightedItemsEnabled(Boolean(weighted?.enabled));
        } else if (
          featRes.reason instanceof ApiError &&
          featRes.reason.status === 401
        ) {
          onUnauthorized();
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [onUnauthorized]);

  const handleBarcodeLookup = useCallback(
    async (barcode: string) => {
      setError(null);
      setLookupResult(null);
      try {
        const res = await lookupBarcode(barcode);
        setLookupResult(res);
        setSearchQuery(res.product.sku);
        await loadProducts(res.product.sku, categoryFilter);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(formatApiErrorMessage(err));
      }
    },
    [categoryFilter, loadProducts, onUnauthorized],
  );

  useBarcodeScanner({
    onScan: (barcode) => {
      void handleBarcodeLookup(barcode);
    },
    enabled: !showFormModal && !showCsvModal,
  });

  async function handleSearchSubmit(nextSearch?: string, nextCat?: string) {
    const q = (nextSearch ?? searchQuery).trim();
    const cat = nextCat ?? categoryFilter;
    setError(null);
    setLookupResult(null);
    try {
      await loadProducts(q, cat);
      if (q && /^\d{4,}$/.test(q)) {
        try {
          const matched = await lookupBarcode(q);
          setLookupResult(matched);
        } catch {
          // Not a direct barcode match; text search already ran
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    }
  }

  function openCreateModal() {
    setEditingProduct(null);
    setSku('');
    setNameAr('');
    setNameEn('');
    setSlug('');
    setCategoryId('');
    setPrimaryBarcode('');
    setPackQuantity('1.000');
    setSoldBy('unit');
    setUnitType('piece');
    setCostPriceEgp('0.00');
    setSellingPriceEgp('0.00');
    setInitialStock('0.000');
    setLowStockThreshold('');
    setVatRateBps('0');
    setItemCode('');
    setIsPublished(false);
    setFormError(null);
    setShowFormModal(true);
  }

  function openEditModal(product: ProductDto) {
    setEditingProduct(product);
    setSku(product.sku);
    setNameAr(product.nameAr);
    setNameEn(product.nameEn ?? '');
    setSlug(product.slug);
    setCategoryId(product.categoryId ?? '');
    setPrimaryBarcode('');
    setPackQuantity('1.000');
    setSoldBy(product.soldBy);
    setUnitType(product.unitType);
    setCostPriceEgp(
      hasCostPrice(product)
        ? formatPiastresToEgp(product.costPricePiastres)
        : '0.00',
    );
    setSellingPriceEgp(formatPiastresToEgp(product.sellingPricePiastres));
    setInitialStock(product.stockQuantity);
    setLowStockThreshold(product.lowStockThreshold ?? '');
    setVatRateBps(String(product.vatRateBps));
    setItemCode(product.itemCode ?? '');
    setIsPublished(product.isPublished);
    setExtraBarcode('');
    setExtraPackQty('1.000');
    setExtraIsPrimary(false);
    setFormError(null);
    setShowFormModal(true);
  }

  function handleSoldByChange(nextSoldBy: ProductSoldBy) {
    setSoldBy(nextSoldBy);
    if (nextSoldBy === 'unit') {
      setUnitType('piece');
    } else if (unitType === 'piece') {
      setUnitType('kg');
    }
  }

  async function handleSaveProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSuccessMsg(null);

    const parsedCost = parseEgpToPiastres(costPriceEgp);
    const parsedSelling = parseEgpToPiastres(sellingPriceEgp);
    if (parsedCost === null || parsedSelling === null) {
      setFormError(ar.products.invalidPriceError);
      return;
    }

    const effectiveSlug = (
      slug.trim() || suggestSlugFromText(sku)
    ).toLowerCase();
    if (!slugSchema.safeParse(effectiveSlug).success) {
      setFormError(ar.products.invalidSlugError);
      return;
    }

    if (
      lowStockThreshold.trim() &&
      !isValidQuantityString(lowStockThreshold.trim())
    ) {
      setFormError(ar.products.invalidQuantityError);
      return;
    }

    const parsedVat = Number(vatRateBps.trim() || '0');
    if (!Number.isInteger(parsedVat) || parsedVat < 0 || parsedVat > 10000) {
      setFormError(ar.errors.VALIDATION_ERROR);
      return;
    }

    setSavingProduct(true);
    try {
      if (editingProduct) {
        const { product } = await updateProduct(editingProduct.id, {
          categoryId: categoryId || null,
          sku: sku.trim(),
          nameAr: nameAr.trim(),
          nameEn: nameEn.trim() ? nameEn.trim() : null,
          slug: effectiveSlug,
          isPublished,
          soldBy,
          unitType,
          costPricePiastres: parsedCost,
          sellingPricePiastres: parsedSelling,
          lowStockThreshold: lowStockThreshold.trim()
            ? lowStockThreshold.trim()
            : null,
          vatRateBps: parsedVat,
          itemCode: itemCode.trim() ? itemCode.trim() : null,
        });
        setProducts((prev) =>
          prev.map((p) => (p.id === product.id ? product : p)),
        );
        setSuccessMsg(ar.products.updatedSuccess);
        setShowFormModal(false);
      } else {
        if (!isValidQuantityString(initialStock.trim())) {
          setFormError(ar.products.invalidQuantityError);
          setSavingProduct(false);
          return;
        }
        if (
          primaryBarcode.trim() &&
          (!isValidQuantityString(packQuantity.trim()) ||
            parseQuantityToMilli(packQuantity.trim()) <= 0n)
        ) {
          setFormError(ar.products.invalidQuantityError);
          setSavingProduct(false);
          return;
        }

        const payload = {
          categoryId: categoryId || null,
          sku: sku.trim(),
          nameAr: nameAr.trim(),
          nameEn: nameEn.trim() ? nameEn.trim() : null,
          images: [] as string[],
          slug: effectiveSlug,
          isPublished,
          soldBy,
          unitType,
          costPricePiastres: parsedCost,
          sellingPricePiastres: parsedSelling,
          trackInventory: true,
          lowStockThreshold: lowStockThreshold.trim()
            ? lowStockThreshold.trim()
            : null,
          vatRateBps: parsedVat,
          itemCode: itemCode.trim() ? itemCode.trim() : null,
          packQuantity: packQuantity.trim() || '1.000',
          ...(primaryBarcode.trim()
            ? {
                primaryBarcode: primaryBarcode.trim(),
              }
            : {}),
          initialStock: initialStock.trim() || '0.000',
        };

        const { product } = await createProduct(payload);
        setProducts((prev) => [product, ...prev]);
        setSuccessMsg(ar.products.createdSuccess);
        setShowFormModal(false);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setFormError(formatApiErrorMessage(err));
    } finally {
      setSavingProduct(false);
    }
  }

  async function handleDeleteProduct(productId: string) {
    setError(null);
    setSuccessMsg(null);
    try {
      await deleteProduct(productId);
      setProducts((prev) => prev.filter((p) => p.id !== productId));
      setSuccessMsg(ar.products.deletedSuccess);
      if (editingProduct?.id === productId) {
        setShowFormModal(false);
        setEditingProduct(null);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      const msg = formatApiErrorMessage(err);
      setError(msg);
      setFormError(msg);
    }
  }

  async function handleAddExtraBarcode(barcodeOverride?: string) {
    if (!editingProduct) return;
    const code = (barcodeOverride ?? extraBarcode).trim();
    if (!code) return;

    if (
      !isValidQuantityString(extraPackQty.trim()) ||
      parseQuantityToMilli(extraPackQty.trim()) <= 0n
    ) {
      setFormError(ar.products.invalidQuantityError);
      return;
    }

    setFormError(null);
    setAddingBarcode(true);
    try {
      const { barcode } = await addProductBarcode(editingProduct.id, {
        barcode: code,
        packQuantity: extraPackQty.trim(),
        isPrimary: extraIsPrimary,
      });

      const updateBarcodes = (p: ProductDto): ProductDto => {
        if (p.id !== editingProduct.id) return p;
        const nextBarcodes = extraIsPrimary
          ? p.barcodes.map((b) => ({ ...b, isPrimary: false }))
          : p.barcodes;
        return { ...p, barcodes: [...nextBarcodes, barcode] };
      };

      setProducts((prev) => prev.map(updateBarcodes));
      setEditingProduct((prev) => (prev ? updateBarcodes(prev) : prev));
      setExtraBarcode('');
      setExtraPackQty('1.000');
      setExtraIsPrimary(false);
      setSuccessMsg(ar.products.barcodeAddedSuccess);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setFormError(formatApiErrorMessage(err));
    } finally {
      setAddingBarcode(false);
    }
  }

  async function handleDeleteExtraBarcode(barcodeId: string) {
    if (!editingProduct) return;
    setFormError(null);
    try {
      await deleteProductBarcode(editingProduct.id, barcodeId);
      const removeBarcode = (p: ProductDto): ProductDto =>
        p.id === editingProduct.id
          ? { ...p, barcodes: p.barcodes.filter((b) => b.id !== barcodeId) }
          : p;

      setProducts((prev) => prev.map(removeBarcode));
      setEditingProduct((prev) => (prev ? removeBarcode(prev) : prev));
      setSuccessMsg(ar.products.barcodeDeletedSuccess);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setFormError(formatApiErrorMessage(err));
    }
  }

  async function handleCsvFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
  }

  async function handleCsvImport(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setCsvError(null);
    setCsvResult(null);

    if (!csvText.trim()) {
      setCsvError(ar.products.csvEmptyError);
      return;
    }

    setImportingCsv(true);
    try {
      const result = await importProductsCsv({ csvText });
      setCsvResult(result);
      await loadProducts(searchQuery, categoryFilter);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setCsvError(formatApiErrorMessage(err));
    } finally {
      setImportingCsv(false);
    }
  }

  return (
    <main className="page-shell" dir="rtl">
      <header className="topbar">
        <div>
          <strong>{ar.appName}</strong>
          <span className="sep">•</span>
          <span>{session.store.nameAr}</span>
        </div>
        <nav className="topbar-actions" aria-label={ar.nav.products}>
          <button
            type="button"
            className="btn-secondary"
            data-testid="nav-home"
            onClick={() => onNavigate('/')}
          >
            {ar.nav.home}
          </button>
          {isManagerOrOwner && (
            <>
              <button
                type="button"
                className="btn-secondary"
                data-testid="nav-stock"
                onClick={() => onNavigate('/stock')}
              >
                {ar.nav.stock}
              </button>
              <button
                type="button"
                className="btn-secondary"
                data-testid="nav-scale-configs"
                onClick={() => onNavigate('/scale-configs')}
              >
                {ar.nav.scaleConfigs}
              </button>
            </>
          )}
          {isOwner && (
            <>
              <button
                type="button"
                className="btn-secondary"
                data-testid="nav-settings"
                onClick={() => onNavigate('/settings')}
              >
                {ar.nav.settings}
              </button>
              <button
                type="button"
                className="btn-secondary"
                data-testid="nav-users"
                onClick={() => onNavigate('/users')}
              >
                {ar.nav.users}
              </button>
            </>
          )}
          <button
            type="button"
            className="btn-danger"
            data-testid="nav-logout"
            onClick={onLogout}
          >
            {ar.nav.logout}
          </button>
        </nav>
      </header>

      <section className="card">
        <div className="section-header">
          <h1>{ar.products.title}</h1>
          {isManagerOrOwner && (
            <div className="inline-actions">
              <button
                type="button"
                className="btn-secondary"
                data-testid="open-csv-import-btn"
                onClick={() => {
                  setCsvError(null);
                  setCsvResult(null);
                  setShowCsvModal(true);
                }}
              >
                {ar.products.importCsvBtn}
              </button>
              <button
                type="button"
                className="btn-primary"
                data-testid="add-product-btn"
                onClick={openCreateModal}
              >
                {ar.products.addProductBtn}
              </button>
            </div>
          )}
        </div>

        <form
          className="filter-bar"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSearchSubmit();
          }}
        >
          <input
            type="search"
            className="search-input"
            data-testid="products-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={ar.products.searchPlaceholder}
          />
          <select
            aria-label={ar.products.categoryFilterLabel}
            data-testid="products-category-filter"
            value={categoryFilter}
            onChange={(e) => {
              const nextCat = e.target.value;
              setCategoryFilter(nextCat);
              void handleSearchSubmit(searchQuery, nextCat);
            }}
          >
            <option value="">{ar.common.all}</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.nameAr}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="btn-primary"
            data-testid="products-search-submit"
          >
            {ar.common.search}
          </button>
        </form>

        {lookupResult && (
          <div
            className="alert-success"
            role="status"
            data-testid="barcode-lookup-banner"
          >
            <strong>{ar.products.barcodeMatchedPrefix}</strong>{' '}
            {lookupResult.product.nameAr} ({lookupResult.product.sku})
            {lookupResult.kind === 'scale' && (
              <span>
                {' — '}
                {lookupResult.parsed.valueType === 'weight'
                  ? `${ar.products.scalePreviewWeight} ${lookupResult.parsed.quantity}`
                  : `${ar.products.scalePreviewPrice} ${formatPiastresToEgp(lookupResult.parsed.pricePiastres)} ${ar.currency}`}
              </span>
            )}
          </div>
        )}

        {error && (
          <div role="alert" className="alert-error">
            {error}
          </div>
        )}
        {successMsg && (
          <div role="status" className="alert-success">
            {successMsg}
          </div>
        )}

        {loading ? (
          <p className="muted">{ar.loading}</p>
        ) : products.length === 0 ? (
          <p className="muted" data-testid="products-empty">
            {ar.products.emptyList}
          </p>
        ) : (
          <div className="table-wrap">
            <table data-testid="products-table">
              <thead>
                <tr>
                  <th>{ar.products.colSku}</th>
                  <th>{ar.products.colName}</th>
                  <th>{ar.products.colCategory}</th>
                  <th>{ar.products.colSoldBy}</th>
                  {isManagerOrOwner && <th>{ar.products.colCostPrice}</th>}
                  <th>{ar.products.colSellingPrice}</th>
                  <th>{ar.products.colStock}</th>
                  <th>{ar.products.colBarcodes}</th>
                  {isManagerOrOwner && <th>{ar.common.actions}</th>}
                </tr>
              </thead>
              <tbody>
                {products.map((product) => {
                  const cat = product.categoryId
                    ? categoryMap.get(product.categoryId)
                    : undefined;
                  return (
                    <tr
                      key={product.id}
                      data-testid={`product-row-${product.sku}`}
                    >
                      <td dir="ltr">{product.sku}</td>
                      <td>
                        <div>{product.nameAr}</div>
                        {product.nameEn && (
                          <div className="muted small-text" dir="ltr">
                            {product.nameEn}
                          </div>
                        )}
                      </td>
                      <td>{cat ? cat.nameAr : ar.common.none}</td>
                      <td>
                        {ar.units.soldBy[product.soldBy]} (
                        {ar.units.unitType[product.unitType]})
                      </td>
                      {isManagerOrOwner && (
                        <td dir="ltr">
                          {hasCostPrice(product)
                            ? formatPiastresToEgp(product.costPricePiastres)
                            : ar.common.none}
                        </td>
                      )}
                      <td dir="ltr">
                        {formatPiastresToEgp(product.sellingPricePiastres)}
                      </td>
                      <td dir="ltr">{product.stockQuantity}</td>
                      <td>
                        <div className="barcode-list">
                          {product.barcodes.map((b) => (
                            <span key={b.id} className="badge" dir="ltr">
                              {b.barcode}
                              {b.packQuantity !== '1.000'
                                ? ` × ${b.packQuantity}`
                                : ''}
                            </span>
                          ))}
                        </div>
                      </td>
                      {isManagerOrOwner && (
                        <td>
                          <div className="inline-actions">
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              data-testid={`edit-product-${product.sku}`}
                              onClick={() => openEditModal(product)}
                            >
                              {ar.common.edit}
                            </button>
                            <button
                              type="button"
                              className="btn-danger btn-sm"
                              data-testid={`delete-product-${product.sku}`}
                              onClick={() =>
                                void handleDeleteProduct(product.id)
                              }
                            >
                              {ar.common.delete}
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {showFormModal && isManagerOrOwner && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <section className="card modal-card" data-testid="product-form-panel">
            <div className="section-header">
              <h2>
                {editingProduct
                  ? ar.products.editModalTitle
                  : ar.products.createModalTitle}
              </h2>
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => setShowFormModal(false)}
              >
                {ar.common.cancel}
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSaveProduct(e)}
              className="form-grid"
            >
              <label className="field">
                <span>{ar.products.skuLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  data-testid="product-sku-input"
                  value={sku}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSku(next);
                    if (!editingProduct && !slug) {
                      setSlug(suggestSlugFromText(next));
                    }
                  }}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.products.nameArLabel}</span>
                <input
                  type="text"
                  data-testid="product-name-ar-input"
                  value={nameAr}
                  onChange={(e) => setNameAr(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.products.nameEnLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  data-testid="product-name-en-input"
                  value={nameEn}
                  onChange={(e) => setNameEn(e.target.value)}
                />
              </label>

              <label className="field">
                <span>{ar.products.slugLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  data-testid="product-slug-input"
                  placeholder={ar.products.slugPlaceholder}
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.products.categoryLabel}</span>
                <select
                  data-testid="product-category-select"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                >
                  <option value="">{ar.products.noCategoryOption}</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.nameAr}
                    </option>
                  ))}
                </select>
              </label>

              {!editingProduct && (
                <>
                  <label className="field">
                    <span>{ar.products.primaryBarcodeLabel}</span>
                    <input
                      type="text"
                      dir="ltr"
                      data-testid="product-primary-barcode-input"
                      placeholder={ar.products.primaryBarcodePlaceholder}
                      value={primaryBarcode}
                      onChange={(e) => setPrimaryBarcode(e.target.value)}
                      onKeyDown={createBarcodeInputKeyDownHandler((scanned) =>
                        setPrimaryBarcode(scanned),
                      )}
                    />
                  </label>

                  <label className="field">
                    <span>{ar.products.packQuantityLabel}</span>
                    <input
                      type="text"
                      dir="ltr"
                      data-testid="product-pack-qty-input"
                      value={packQuantity}
                      onChange={(e) => setPackQuantity(e.target.value)}
                    />
                  </label>
                </>
              )}

              <label className="field">
                <span>{ar.products.soldByLabel}</span>
                <select
                  data-testid="product-sold-by-select"
                  value={soldBy}
                  onChange={(e) =>
                    handleSoldByChange(e.target.value as ProductSoldBy)
                  }
                >
                  <option value="unit">{ar.units.soldBy.unit}</option>
                  <option value="weight" disabled={!weightedItemsEnabled}>
                    {ar.units.soldBy.weight}
                  </option>
                </select>
                {!weightedItemsEnabled && (
                  <span className="muted small-text">
                    {ar.products.weightedDisabledNote}
                  </span>
                )}
              </label>

              <label className="field">
                <span>{ar.products.unitTypeLabel}</span>
                <select
                  data-testid="product-unit-type-select"
                  value={unitType}
                  onChange={(e) =>
                    setUnitType(e.target.value as ProductUnitType)
                  }
                >
                  <option value="piece" disabled={soldBy !== 'unit'}>
                    {ar.units.unitType.piece}
                  </option>
                  <option value="kg" disabled={soldBy !== 'weight'}>
                    {ar.units.unitType.kg}
                  </option>
                  <option value="g" disabled={soldBy !== 'weight'}>
                    {ar.units.unitType.g}
                  </option>
                </select>
              </label>

              <label className="field">
                <span>{ar.products.costPriceLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  inputMode="decimal"
                  data-testid="product-cost-price-input"
                  value={costPriceEgp}
                  onChange={(e) => setCostPriceEgp(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.products.sellingPriceLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  inputMode="decimal"
                  data-testid="product-selling-price-input"
                  value={sellingPriceEgp}
                  onChange={(e) => setSellingPriceEgp(e.target.value)}
                  required
                />
              </label>

              {!editingProduct && (
                <label className="field">
                  <span>{ar.products.initialStockLabel}</span>
                  <input
                    type="text"
                    dir="ltr"
                    inputMode="decimal"
                    data-testid="product-initial-stock-input"
                    value={initialStock}
                    onChange={(e) => setInitialStock(e.target.value)}
                  />
                </label>
              )}

              <label className="field">
                <span>{ar.products.lowStockThresholdLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  inputMode="decimal"
                  data-testid="product-low-stock-input"
                  value={lowStockThreshold}
                  onChange={(e) => setLowStockThreshold(e.target.value)}
                />
              </label>

              <label className="field">
                <span>{ar.products.vatRateBpsLabel}</span>
                <input
                  type="number"
                  dir="ltr"
                  min={0}
                  max={10000}
                  data-testid="product-vat-bps-input"
                  value={vatRateBps}
                  onChange={(e) => setVatRateBps(e.target.value)}
                />
              </label>

              <label className="field">
                <span>{ar.products.itemCodeLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  data-testid="product-item-code-input"
                  value={itemCode}
                  onChange={(e) => setItemCode(e.target.value)}
                />
              </label>

              <label className="checkbox-field">
                <input
                  type="checkbox"
                  data-testid="product-published-checkbox"
                  checked={isPublished}
                  onChange={(e) => setIsPublished(e.target.checked)}
                />
                <span>{ar.products.isPublishedLabel}</span>
              </label>

              <div className="form-actions span-full">
                <button
                  type="submit"
                  className="btn-primary"
                  data-testid="product-save-btn"
                  disabled={savingProduct}
                >
                  {savingProduct ? ar.common.saving : ar.common.save}
                </button>
                {editingProduct && (
                  <button
                    type="button"
                    className="btn-danger"
                    data-testid="modal-delete-product-btn"
                    onClick={() => void handleDeleteProduct(editingProduct.id)}
                  >
                    {ar.common.delete}
                  </button>
                )}
              </div>
            </form>

            {editingProduct && (
              <div
                className="subsection"
                data-testid="product-barcodes-manager"
              >
                <h3>{ar.products.barcodesSectionTitle}</h3>
                <ul className="simple-list">
                  {editingProduct.barcodes.map((b) => (
                    <li key={b.id} className="list-row">
                      <span dir="ltr">
                        {b.barcode} ({ar.products.packBadgePrefix}{' '}
                        {b.packQuantity})
                      </span>
                      <div className="inline-actions">
                        {b.isPrimary && (
                          <span className="badge">
                            {ar.products.primaryBadge}
                          </span>
                        )}
                        <button
                          type="button"
                          className="btn-danger btn-sm"
                          data-testid={`delete-barcode-${b.barcode}`}
                          onClick={() => void handleDeleteExtraBarcode(b.id)}
                        >
                          {ar.common.delete}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>

                <div className="filter-bar">
                  <input
                    type="text"
                    dir="ltr"
                    data-testid="extra-barcode-input"
                    value={extraBarcode}
                    onChange={(e) => setExtraBarcode(e.target.value)}
                    placeholder={ar.products.extraBarcodePlaceholder}
                    onKeyDown={createBarcodeInputKeyDownHandler((scanned) => {
                      setExtraBarcode(scanned);
                      void handleAddExtraBarcode(scanned);
                    })}
                  />
                  <input
                    type="text"
                    dir="ltr"
                    data-testid="extra-pack-qty-input"
                    value={extraPackQty}
                    onChange={(e) => setExtraPackQty(e.target.value)}
                    aria-label={ar.products.packQuantityLabel}
                  />
                  <label className="checkbox-field">
                    <input
                      type="checkbox"
                      checked={extraIsPrimary}
                      onChange={(e) => setExtraIsPrimary(e.target.checked)}
                    />
                    <span>{ar.products.isPrimaryBarcodeLabel}</span>
                  </label>
                  <button
                    type="button"
                    className="btn-secondary"
                    data-testid="add-barcode-btn"
                    disabled={addingBarcode}
                    onClick={() => void handleAddExtraBarcode()}
                  >
                    {ar.products.addBarcodeBtn}
                  </button>
                </div>
              </div>
            )}

            {formError && (
              <div role="alert" className="alert-error">
                {formError}
              </div>
            )}
          </section>
        </div>
      )}

      {showCsvModal && isManagerOrOwner && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <section className="card modal-card" data-testid="csv-import-panel">
            <div className="section-header">
              <h2>{ar.products.csvModalTitle}</h2>
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => setShowCsvModal(false)}
              >
                {ar.common.cancel}
              </button>
            </div>

            <form
              onSubmit={(e) => void handleCsvImport(e)}
              className="form-stack"
            >
              <label className="field">
                <span>{ar.products.csvFileLabel}</span>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  data-testid="csv-file-input"
                  onChange={(e) => void handleCsvFileChange(e)}
                />
              </label>

              <label className="field">
                <span>{ar.products.csvTextareaLabel}</span>
                <textarea
                  rows={8}
                  dir="ltr"
                  data-testid="csv-textarea"
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder={ar.products.csvTextareaPlaceholder}
                />
              </label>

              <div className="form-actions">
                <button
                  type="submit"
                  className="btn-primary"
                  data-testid="csv-import-submit"
                  disabled={importingCsv}
                >
                  {importingCsv
                    ? ar.products.csvSubmitting
                    : ar.products.csvSubmitBtn}
                </button>
              </div>
            </form>

            {csvError && (
              <div role="alert" className="alert-error">
                {csvError}
              </div>
            )}

            {csvResult && (
              <div className="subsection" data-testid="csv-import-result">
                <h3>{ar.products.csvSummaryTitle}</h3>
                <dl className="details-grid">
                  <div>
                    <dt>{ar.products.csvTotalRows}</dt>
                    <dd>{csvResult.totalRows}</dd>
                  </div>
                  <div>
                    <dt>{ar.products.csvCreatedCount}</dt>
                    <dd>{csvResult.createdCount}</dd>
                  </div>
                  <div>
                    <dt>{ar.products.csvUpdatedCount}</dt>
                    <dd>{csvResult.updatedCount}</dd>
                  </div>
                  <div>
                    <dt>{ar.products.csvSkippedCount}</dt>
                    <dd>{csvResult.skippedCount}</dd>
                  </div>
                </dl>

                {csvResult.errors.length > 0 && (
                  <div className="table-wrap">
                    <table data-testid="csv-import-errors-table">
                      <thead>
                        <tr>
                          <th>{ar.products.csvColRow}</th>
                          <th>{ar.products.csvColSku}</th>
                          <th>{ar.products.csvColField}</th>
                          <th>{ar.products.csvColMessage}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {csvResult.errors.map((errRow, idx) => (
                          <tr key={`${errRow.rowNumber}-${idx}`}>
                            <td>{errRow.rowNumber}</td>
                            <td dir="ltr">{errRow.sku ?? ar.common.none}</td>
                            <td dir="ltr">{errRow.field ?? ar.common.none}</td>
                            <td>{errRow.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
