import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import {
  isValidQuantityString,
  parseQuantityToMilli,
  type MeResponse,
  type ProductManagerDto,
  type StockMovementDto,
} from '@codro/shared';
import { ar, formatPiastresToEgp, parseEgpToPiastres } from '../i18n/ar.ts';
import {
  ApiError,
  formatApiErrorMessage,
  listProducts,
  listStockMovements,
  lookupBarcode,
  receiveStock,
  type ProductDto,
} from '../lib/api.ts';
import {
  createBarcodeInputKeyDownHandler,
  useBarcodeScanner,
} from '../lib/scanner.ts';

interface StockReceivePageProps {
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

export function StockReceivePage({
  session,
  onNavigate,
  onLogout,
  onUnauthorized,
}: StockReceivePageProps) {
  const isOwner = session.user.role === 'owner';
  const isManagerOrOwner =
    session.user.role === 'owner' || session.user.role === 'manager';

  const [loading, setLoading] = useState(isManagerOrOwner);
  const [forbidden, setForbidden] = useState(!isManagerOrOwner);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [movements, setMovements] = useState<StockMovementDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [lastUpdatedCostPiastres, setLastUpdatedCostPiastres] = useState<
    number | null
  >(null);

  const [scanInput, setScanInput] = useState('');
  const [selectedProductId, setSelectedProductId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unitCostEgp, setUnitCostEgp] = useState('');
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [movementsFilterProductId, setMovementsFilterProductId] = useState('');

  const productMap = useMemo(() => {
    const map = new Map<string, ProductDto>();
    for (const p of products) {
      map.set(p.id, p);
    }
    return map;
  }, [products]);

  const selectedProduct = selectedProductId
    ? productMap.get(selectedProductId)
    : undefined;

  useEffect(() => {
    if (!isManagerOrOwner) {
      return;
    }

    let cancelled = false;
    Promise.all([listProducts(), listStockMovements()])
      .then(([prodRes, movRes]) => {
        if (cancelled) return;
        setProducts(prodRes.products);
        setMovements(movRes.movements);
        setForbidden(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        if (err instanceof ApiError && err.status === 403) {
          setForbidden(true);
          return;
        }
        setError(formatApiErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isManagerOrOwner, onUnauthorized]);

  const handleBarcodeMatch = useCallback(
    async (barcode: string) => {
      setError(null);
      setSuccessMsg(null);
      setLastUpdatedCostPiastres(null);
      try {
        const res = await lookupBarcode(barcode);
        setSelectedProductId(res.product.id);
        setScanInput(barcode);

        if (res.kind === 'product') {
          setQuantity(res.packQuantity);
        } else if (res.parsed.valueType === 'weight') {
          setQuantity(res.parsed.quantity);
        }

        setProducts((prev) => {
          const exists = prev.some((p) => p.id === res.product.id);
          return exists ? prev : [res.product, ...prev];
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(formatApiErrorMessage(err));
      }
    },
    [onUnauthorized],
  );

  useBarcodeScanner({
    onScan: (barcode) => {
      void handleBarcodeMatch(barcode);
    },
    enabled: isManagerOrOwner,
  });

  async function handleFilterMovements(prodId: string) {
    setMovementsFilterProductId(prodId);
    setError(null);
    try {
      const movRes = await listStockMovements(prodId || undefined);
      setMovements(movRes.movements);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    }
  }

  async function handleReceiveSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setLastUpdatedCostPiastres(null);

    if (!selectedProductId) {
      setError(ar.errors.PRODUCT_NOT_FOUND);
      return;
    }

    const trimmedQty = quantity.trim();
    if (
      !isValidQuantityString(trimmedQty) ||
      parseQuantityToMilli(trimmedQty) <= 0n
    ) {
      setError(ar.stock.invalidQuantity);
      return;
    }

    let unitCostPiastres: number | undefined;
    if (unitCostEgp.trim() !== '') {
      const parsedCost = parseEgpToPiastres(unitCostEgp);
      if (parsedCost === null) {
        setError(ar.stock.invalidCost);
        return;
      }
      unitCostPiastres = parsedCost;
    }

    setSubmitting(true);
    try {
      const res = await receiveStock({
        productId: selectedProductId,
        quantity: trimmedQty,
        ...(unitCostPiastres !== undefined ? { unitCostPiastres } : {}),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
      });

      setProducts((prev) =>
        prev.map((p) =>
          p.id === res.productId
            ? {
                ...p,
                stockQuantity: res.quantity,
                costPricePiastres: res.newCostPricePiastres,
              }
            : p,
        ),
      );
      setMovements((prev) => [res.movement, ...prev]);
      setLastUpdatedCostPiastres(res.newCostPricePiastres);
      setSuccessMsg(ar.stock.receiveSuccess);
      setQuantity('1');
      setUnitCostEgp('');
      setReason('');
      setReference('');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    } finally {
      setSubmitting(false);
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
        <nav className="topbar-actions" aria-label={ar.nav.stock}>
          <button
            type="button"
            className="btn-secondary"
            data-testid="nav-home"
            onClick={() => onNavigate('/')}
          >
            {ar.nav.home}
          </button>
          <button
            type="button"
            className="btn-secondary"
            data-testid="nav-products"
            onClick={() => onNavigate('/products')}
          >
            {ar.nav.products}
          </button>
          {isManagerOrOwner && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="nav-scale-configs"
              onClick={() => onNavigate('/scale-configs')}
            >
              {ar.nav.scaleConfigs}
            </button>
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

      {loading && <div className="card">{ar.loading}</div>}

      {!loading && forbidden && (
        <section className="card alert-error" role="alert">
          <h1>{ar.common.forbiddenTitle}</h1>
          <p>{ar.common.forbiddenManagerMessage}</p>
        </section>
      )}

      {!loading && !forbidden && (
        <div className="stack-lg">
          <section className="card">
            <h1>{ar.stock.title}</h1>

            <div className="subsection">
              <h2>{ar.stock.scanTitle}</h2>
              <div className="filter-bar">
                <input
                  type="text"
                  dir="ltr"
                  className="search-input"
                  data-testid="stock-barcode-input"
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  placeholder={ar.stock.scanPlaceholder}
                  onKeyDown={createBarcodeInputKeyDownHandler((scanned) => {
                    void handleBarcodeMatch(scanned);
                  })}
                />
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="stock-barcode-lookup-btn"
                  onClick={() => {
                    if (scanInput.trim()) {
                      void handleBarcodeMatch(scanInput.trim());
                    }
                  }}
                >
                  {ar.stock.scanBtn}
                </button>
              </div>
            </div>

            {selectedProduct && (
              <div
                className="alert-success"
                role="status"
                data-testid="stock-selected-product-banner"
              >
                <strong>{ar.stock.matchedBanner}</strong>{' '}
                {selectedProduct.nameAr} ({selectedProduct.sku}) —{' '}
                {ar.stock.currentStockLabel}{' '}
                <span dir="ltr" data-testid="stock-selected-product-quantity">
                  {selectedProduct.stockQuantity}
                </span>
                {hasCostPrice(selectedProduct) && (
                  <>
                    {' — '}
                    {ar.stock.currentCostLabel}{' '}
                    <span dir="ltr" data-testid="stock-selected-product-cost">
                      {formatPiastresToEgp(selectedProduct.costPricePiastres)}
                    </span>{' '}
                    {ar.currency}
                  </>
                )}
              </div>
            )}

            <form
              onSubmit={(e) => void handleReceiveSubmit(e)}
              className="form-grid"
              data-testid="stock-receive-form"
            >
              <label className="field">
                <span>{ar.stock.productLabel}</span>
                <select
                  data-testid="stock-product-select"
                  value={selectedProductId}
                  onChange={(e) => setSelectedProductId(e.target.value)}
                  required
                >
                  <option value="">{ar.stock.selectProductPlaceholder}</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.nameAr} ({p.sku})
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>{ar.stock.quantityLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  inputMode="decimal"
                  data-testid="stock-quantity-input"
                  placeholder={ar.stock.quantityPlaceholder}
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.stock.unitCostLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  inputMode="decimal"
                  data-testid="stock-unit-cost-input"
                  placeholder={ar.stock.unitCostPlaceholder}
                  value={unitCostEgp}
                  onChange={(e) => setUnitCostEgp(e.target.value)}
                />
              </label>

              <label className="field">
                <span>{ar.stock.reasonLabel}</span>
                <input
                  type="text"
                  data-testid="stock-reason-input"
                  placeholder={ar.stock.reasonPlaceholder}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>

              <label className="field">
                <span>{ar.stock.referenceLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  data-testid="stock-reference-input"
                  placeholder={ar.stock.referencePlaceholder}
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                />
              </label>

              <div className="form-actions">
                <button
                  type="submit"
                  className="btn-primary"
                  data-testid="stock-receive-submit"
                  disabled={submitting}
                >
                  {submitting ? ar.stock.submitting : ar.stock.submitBtn}
                </button>
              </div>
            </form>

            {error && (
              <div role="alert" className="alert-error">
                {error}
              </div>
            )}
            {successMsg && (
              <div
                role="status"
                className="alert-success"
                data-testid="stock-receive-success"
              >
                <span>{successMsg}</span>
                {lastUpdatedCostPiastres !== null && (
                  <>
                    {' — '}
                    <span>{ar.stock.updatedCostLabel}</span>{' '}
                    <span dir="ltr" data-testid="stock-updated-cost">
                      {formatPiastresToEgp(lastUpdatedCostPiastres)}
                    </span>{' '}
                    <span>{ar.currency}</span>
                  </>
                )}
              </div>
            )}
          </section>

          <section className="card">
            <div className="section-header">
              <h2>{ar.stock.movementsTitle}</h2>
              <select
                aria-label={ar.stock.filterByProductLabel}
                data-testid="stock-movements-filter"
                value={movementsFilterProductId}
                onChange={(e) => void handleFilterMovements(e.target.value)}
              >
                <option value="">{ar.common.all}</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.nameAr} ({p.sku})
                  </option>
                ))}
              </select>
            </div>

            {movements.length === 0 ? (
              <p className="muted">{ar.stock.emptyMovements}</p>
            ) : (
              <div className="table-wrap">
                <table data-testid="stock-movements-table">
                  <thead>
                    <tr>
                      <th>{ar.stock.colDate}</th>
                      <th>{ar.stock.colProduct}</th>
                      <th>{ar.stock.colType}</th>
                      <th>{ar.stock.colBefore}</th>
                      <th>{ar.stock.colDelta}</th>
                      <th>{ar.stock.colAfter}</th>
                      <th>{ar.stock.colUnitCost}</th>
                      <th>{ar.stock.colReason}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {movements.map((m) => {
                      const prod = productMap.get(m.productId);
                      return (
                        <tr key={m.id}>
                          <td dir="ltr">
                            {new Date(m.createdAt).toLocaleString('ar-EG')}
                          </td>
                          <td>
                            {prod
                              ? `${prod.nameAr} (${prod.sku})`
                              : m.productId}
                          </td>
                          <td>
                            <span className="badge">
                              {ar.movementTypes[m.movementType]}
                            </span>
                          </td>
                          <td dir="ltr">{m.quantityBefore}</td>
                          <td dir="ltr">{m.quantityDelta}</td>
                          <td dir="ltr">{m.quantityAfter}</td>
                          <td dir="ltr">
                            {m.unitCostPiastres !== null
                              ? formatPiastresToEgp(m.unitCostPiastres)
                              : ar.common.none}
                          </td>
                          <td>{m.reason ?? ar.common.none}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
