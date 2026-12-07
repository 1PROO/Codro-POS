import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  isValidQuantityString,
  slugSchema,
  type CategoryDto,
  type MeResponse,
  type StoreFeatureDto,
  type StoreFeatureKey,
  type StoreSettingsDto,
} from '@codro/shared';
import { ar, formatBpsToPercent } from '../i18n/ar.ts';
import {
  ApiError,
  createCategory,
  deleteCategory,
  formatApiErrorMessage,
  getStoreSettings,
  listCategories,
  listStoreFeatures,
  updateCategory,
  updateStoreFeature,
  updateStoreSettings,
} from '../lib/api.ts';

interface StoreSettingsPageProps {
  session: MeResponse;
  onNavigate: (
    path:
      '/' | '/users' | '/products' | '/scale-configs' | '/stock' | '/settings',
  ) => void;
  onLogout: () => void;
  onUnauthorized: () => void;
}

function suggestCategorySlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function StoreSettingsPage({
  session,
  onNavigate,
  onLogout,
  onUnauthorized,
}: StoreSettingsPageProps) {
  const isOwner = session.user.role === 'owner';
  const isManagerOrOwner =
    session.user.role === 'owner' || session.user.role === 'manager';

  const [loading, setLoading] = useState(isManagerOrOwner);
  const [forbidden, setForbidden] = useState(!isManagerOrOwner);
  const [features, setFeatures] = useState<StoreFeatureDto[]>([]);
  const [settings, setSettings] = useState<StoreSettingsDto | null>(null);
  const [categories, setCategories] = useState<CategoryDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [togglingKey, setTogglingKey] = useState<StoreFeatureKey | null>(null);

  // Settings form state
  const [allowNegativeStock, setAllowNegativeStock] = useState(false);
  const [defaultLowStockThreshold, setDefaultLowStockThreshold] =
    useState('5.000');
  const [maxCashierDiscountBps, setMaxCashierDiscountBps] = useState('0');
  const [pricesIncludeVat, setPricesIncludeVat] = useState(true);
  const [taxRegistrationNumber, setTaxRegistrationNumber] = useState('');
  const [receiptHeaderAr, setReceiptHeaderAr] = useState('');
  const [receiptFooterAr, setReceiptFooterAr] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);

  // Category create/edit state
  const [catNameAr, setCatNameAr] = useState('');
  const [catNameEn, setCatNameEn] = useState('');
  const [catSlug, setCatSlug] = useState('');
  const [catSortOrder, setCatSortOrder] = useState('0');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [savingCat, setSavingCat] = useState(false);

  const hydrateSettingsForm = useCallback((s: StoreSettingsDto) => {
    setSettings(s);
    setAllowNegativeStock(s.allowNegativeStock);
    setDefaultLowStockThreshold(s.defaultLowStockThreshold);
    setMaxCashierDiscountBps(String(s.maxCashierDiscountBps));
    setPricesIncludeVat(s.pricesIncludeVat);
    setTaxRegistrationNumber(s.taxRegistrationNumber ?? '');
    setReceiptHeaderAr(s.receiptHeaderAr ?? '');
    setReceiptFooterAr(s.receiptFooterAr ?? '');
  }, []);

  useEffect(() => {
    if (!isManagerOrOwner) {
      return;
    }

    let cancelled = false;
    Promise.allSettled([
      listStoreFeatures(),
      getStoreSettings(),
      listCategories(),
    ])
      .then(([featRes, setRes, catRes]) => {
        if (cancelled) return;
        for (const r of [featRes, setRes, catRes]) {
          if (
            r.status === 'rejected' &&
            r.reason instanceof ApiError &&
            r.reason.status === 401
          ) {
            onUnauthorized();
            return;
          }
        }

        if (featRes.status === 'fulfilled') {
          setFeatures(featRes.value.features);
        }
        if (setRes.status === 'fulfilled') {
          hydrateSettingsForm(setRes.value.settings);
        }
        if (catRes.status === 'fulfilled') {
          setCategories(catRes.value.categories);
        }
        setForbidden(false);
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [hydrateSettingsForm, isManagerOrOwner, onUnauthorized]);

  async function handleToggleFeature(feature: StoreFeatureDto) {
    if (!isOwner) return;
    setError(null);
    setSuccessMsg(null);
    setTogglingKey(feature.featureKey);
    try {
      const res = await updateStoreFeature(feature.featureKey, {
        enabled: !feature.enabled,
      });
      setFeatures((prev) =>
        prev.map((f) =>
          f.featureKey === res.feature.featureKey ? res.feature : f,
        ),
      );
      setSuccessMsg(ar.settings.featureUpdatedSuccess);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    } finally {
      setTogglingKey(null);
    }
  }

  async function handleSaveSettings(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!isOwner) return;
    setError(null);
    setSuccessMsg(null);

    if (!isValidQuantityString(defaultLowStockThreshold.trim())) {
      setError(ar.settings.invalidSettingsError);
      return;
    }

    const discountBps = Number(maxCashierDiscountBps);
    if (
      !Number.isInteger(discountBps) ||
      discountBps < 0 ||
      discountBps > 10000
    ) {
      setError(ar.settings.invalidSettingsError);
      return;
    }

    setSavingSettings(true);
    try {
      const { settings: updated } = await updateStoreSettings({
        allowNegativeStock,
        defaultLowStockThreshold: defaultLowStockThreshold.trim(),
        maxCashierDiscountBps: discountBps,
        pricesIncludeVat,
        taxRegistrationNumber: taxRegistrationNumber.trim()
          ? taxRegistrationNumber.trim()
          : null,
        receiptHeaderAr: receiptHeaderAr.trim() ? receiptHeaderAr.trim() : null,
        receiptFooterAr: receiptFooterAr.trim() ? receiptFooterAr.trim() : null,
      });
      hydrateSettingsForm(updated);
      setSuccessMsg(ar.settings.settingsUpdatedSuccess);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    } finally {
      setSavingSettings(false);
    }
  }

  function startEditCategory(cat: CategoryDto) {
    setEditingCatId(cat.id);
    setCatNameAr(cat.nameAr);
    setCatNameEn(cat.nameEn ?? '');
    setCatSlug(cat.slug);
    setCatSortOrder(String(cat.sortOrder));
  }

  function resetCategoryForm() {
    setEditingCatId(null);
    setCatNameAr('');
    setCatNameEn('');
    setCatSlug('');
    setCatSortOrder('0');
  }

  async function handleSaveCategory(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const effectiveSlug = (
      catSlug.trim() || suggestCategorySlug(catNameEn || catNameAr)
    ).toLowerCase();
    if (!slugSchema.safeParse(effectiveSlug).success) {
      setError(ar.products.invalidSlugError);
      return;
    }

    const sortOrder = Number(catSortOrder || '0');
    if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) {
      setError(ar.errors.VALIDATION_ERROR);
      return;
    }

    setSavingCat(true);
    try {
      if (editingCatId) {
        const { category } = await updateCategory(editingCatId, {
          nameAr: catNameAr.trim(),
          nameEn: catNameEn.trim() ? catNameEn.trim() : null,
          slug: effectiveSlug,
          sortOrder,
        });
        setCategories((prev) =>
          prev.map((c) => (c.id === category.id ? category : c)),
        );
        resetCategoryForm();
        setSuccessMsg(ar.settings.catUpdatedSuccess);
      } else {
        const { category } = await createCategory({
          nameAr: catNameAr.trim(),
          nameEn: catNameEn.trim() ? catNameEn.trim() : null,
          slug: effectiveSlug,
          sortOrder,
        });
        setCategories((prev) => [...prev, category]);
        resetCategoryForm();
        setSuccessMsg(ar.settings.catCreatedSuccess);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    } finally {
      setSavingCat(false);
    }
  }

  async function handleDeleteCategory(id: string) {
    setError(null);
    setSuccessMsg(null);
    try {
      await deleteCategory(id);
      setCategories((prev) => prev.filter((c) => c.id !== id));
      if (editingCatId === id) {
        resetCategoryForm();
      }
      setSuccessMsg(ar.settings.catDeletedSuccess);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    }
  }

  const discountPreviewBps = Number(maxCashierDiscountBps);

  return (
    <main className="page-shell" dir="rtl">
      <header className="topbar">
        <div>
          <strong>{ar.appName}</strong>
          <span className="sep">•</span>
          <span>{session.store.nameAr}</span>
        </div>
        <nav className="topbar-actions" aria-label={ar.nav.settings}>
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
            <button
              type="button"
              className="btn-secondary"
              data-testid="nav-users"
              onClick={() => onNavigate('/users')}
            >
              {ar.nav.users}
            </button>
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

          {/* Store Features */}
          <section className="card" data-testid="store-features-panel">
            <h1>{ar.settings.title}</h1>
            <h2>{ar.settings.featuresTitle}</h2>
            <p className="muted">
              {isOwner
                ? ar.settings.featuresSubtitle
                : ar.settings.ownerOnlyNote}
            </p>

            <div className="features-list">
              {features.map((feat) => {
                const meta = ar.features[feat.featureKey];
                return (
                  <div
                    key={feat.featureKey}
                    className="feature-row"
                    data-testid={`feature-row-${feat.featureKey}`}
                  >
                    <div>
                      <strong>{meta.label}</strong>
                      <div className="muted small-text">{meta.description}</div>
                    </div>
                    <div className="inline-actions">
                      <span
                        className={
                          feat.enabled ? 'status-active' : 'status-inactive'
                        }
                      >
                        {feat.enabled ? ar.common.enabled : ar.common.disabled}
                      </span>
                      {isOwner && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={feat.enabled}
                          className={
                            feat.enabled
                              ? 'btn-danger btn-sm'
                              : 'btn-primary btn-sm'
                          }
                          data-testid={`feature-toggle-${feat.featureKey}`}
                          disabled={togglingKey === feat.featureKey}
                          onClick={() => void handleToggleFeature(feat)}
                        >
                          {feat.enabled
                            ? ar.scaleConfigs.deactivateBtn
                            : ar.scaleConfigs.activateBtn}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Store Settings */}
          {settings && (
            <section className="card">
              <h2>{ar.settings.generalTitle}</h2>
              {!isOwner && <p className="muted">{ar.settings.ownerOnlyNote}</p>}
              <form
                onSubmit={(e) => void handleSaveSettings(e)}
                className="form-grid"
                data-testid="store-settings-form"
              >
                <label className="checkbox-field">
                  <input
                    type="checkbox"
                    data-testid="setting-allow-negative-stock"
                    checked={allowNegativeStock}
                    disabled={!isOwner}
                    onChange={(e) => setAllowNegativeStock(e.target.checked)}
                  />
                  <span>{ar.settings.allowNegativeStockLabel}</span>
                </label>

                <label className="checkbox-field">
                  <input
                    type="checkbox"
                    data-testid="setting-prices-include-vat"
                    checked={pricesIncludeVat}
                    disabled={!isOwner}
                    onChange={(e) => setPricesIncludeVat(e.target.checked)}
                  />
                  <span>{ar.settings.pricesIncludeVatLabel}</span>
                </label>

                <label className="field">
                  <span>{ar.settings.defaultLowStockLabel}</span>
                  <input
                    type="text"
                    dir="ltr"
                    inputMode="decimal"
                    data-testid="setting-low-stock-threshold"
                    value={defaultLowStockThreshold}
                    disabled={!isOwner}
                    onChange={(e) =>
                      setDefaultLowStockThreshold(e.target.value)
                    }
                    required
                  />
                </label>

                <label className="field">
                  <span>
                    {ar.settings.maxCashierDiscountLabel} (
                    {formatBpsToPercent(discountPreviewBps)})
                  </span>
                  <input
                    type="number"
                    dir="ltr"
                    min={0}
                    max={10000}
                    data-testid="setting-max-discount-bps"
                    value={maxCashierDiscountBps}
                    disabled={!isOwner}
                    onChange={(e) => setMaxCashierDiscountBps(e.target.value)}
                    required
                  />
                </label>

                <label className="field">
                  <span>{ar.settings.taxRegNumberLabel}</span>
                  <input
                    type="text"
                    dir="ltr"
                    data-testid="setting-tax-number"
                    value={taxRegistrationNumber}
                    disabled={!isOwner}
                    onChange={(e) => setTaxRegistrationNumber(e.target.value)}
                  />
                </label>

                <label className="field span-full">
                  <span>{ar.settings.receiptHeaderLabel}</span>
                  <textarea
                    rows={2}
                    data-testid="setting-receipt-header"
                    value={receiptHeaderAr}
                    disabled={!isOwner}
                    onChange={(e) => setReceiptHeaderAr(e.target.value)}
                  />
                </label>

                <label className="field span-full">
                  <span>{ar.settings.receiptFooterLabel}</span>
                  <textarea
                    rows={2}
                    data-testid="setting-receipt-footer"
                    value={receiptFooterAr}
                    disabled={!isOwner}
                    onChange={(e) => setReceiptFooterAr(e.target.value)}
                  />
                </label>

                {isOwner && (
                  <div className="form-actions span-full">
                    <button
                      type="submit"
                      className="btn-primary"
                      data-testid="save-settings-btn"
                      disabled={savingSettings}
                    >
                      {savingSettings
                        ? ar.common.saving
                        : ar.settings.saveSettingsBtn}
                    </button>
                  </div>
                )}
              </form>
            </section>
          )}

          {/* Categories Management */}
          <section className="card" data-testid="categories-section">
            <h2>{ar.settings.categoriesTitle}</h2>
            <form
              onSubmit={(e) => void handleSaveCategory(e)}
              className="form-grid"
            >
              <label className="field">
                <span>{ar.settings.catNameArLabel}</span>
                <input
                  type="text"
                  data-testid="category-name-ar-input"
                  value={catNameAr}
                  onChange={(e) => setCatNameAr(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.settings.catNameEnLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  data-testid="category-name-en-input"
                  value={catNameEn}
                  onChange={(e) => {
                    const next = e.target.value;
                    setCatNameEn(next);
                    if (!editingCatId && !catSlug) {
                      setCatSlug(suggestCategorySlug(next));
                    }
                  }}
                />
              </label>

              <label className="field">
                <span>{ar.settings.catSlugLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  data-testid="category-slug-input"
                  value={catSlug}
                  onChange={(e) => setCatSlug(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.settings.catSortOrderLabel}</span>
                <input
                  type="number"
                  dir="ltr"
                  min={0}
                  max={100000}
                  data-testid="category-sort-input"
                  value={catSortOrder}
                  onChange={(e) => setCatSortOrder(e.target.value)}
                />
              </label>

              <div className="form-actions">
                <button
                  type="submit"
                  className="btn-primary"
                  data-testid="category-submit-btn"
                  disabled={savingCat}
                >
                  {savingCat
                    ? ar.common.saving
                    : editingCatId
                      ? ar.common.save
                      : ar.settings.createCatBtn}
                </button>
                {editingCatId && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={resetCategoryForm}
                  >
                    {ar.common.cancel}
                  </button>
                )}
              </div>
            </form>

            {categories.length === 0 ? (
              <p className="muted">{ar.settings.emptyCategories}</p>
            ) : (
              <div className="table-wrap subsection">
                <table data-testid="categories-table">
                  <thead>
                    <tr>
                      <th>{ar.settings.colCatNameAr}</th>
                      <th>{ar.settings.colCatNameEn}</th>
                      <th>{ar.settings.colCatSlug}</th>
                      <th>{ar.settings.colCatSort}</th>
                      <th>{ar.common.actions}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {categories.map((cat) => (
                      <tr key={cat.id} data-testid={`category-row-${cat.slug}`}>
                        <td>{cat.nameAr}</td>
                        <td dir="ltr">{cat.nameEn ?? ar.common.none}</td>
                        <td dir="ltr">{cat.slug}</td>
                        <td dir="ltr">{cat.sortOrder}</td>
                        <td>
                          <div className="inline-actions">
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              onClick={() => startEditCategory(cat)}
                            >
                              {ar.common.edit}
                            </button>
                            <button
                              type="button"
                              className="btn-danger btn-sm"
                              onClick={() => void handleDeleteCategory(cat.id)}
                            >
                              {ar.common.delete}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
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
