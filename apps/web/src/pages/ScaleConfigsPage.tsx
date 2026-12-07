import { useEffect, useState, type FormEvent } from 'react';
import type {
  InferScaleConfigResponse,
  MeResponse,
  ScaleBarcodeConfigLike,
  ScaleConfigDto,
  ScaleValueType,
} from '@codro/shared';
import { ar, formatPiastresToEgp } from '../i18n/ar.ts';
import {
  ApiError,
  createScaleConfig,
  deleteScaleConfig,
  formatApiErrorMessage,
  getScalePresets,
  inferScaleConfig,
  listScaleConfigs,
  listStoreFeatures,
  updateScaleConfig,
} from '../lib/api.ts';
import { createBarcodeInputKeyDownHandler } from '../lib/scanner.ts';

interface ScaleConfigsPageProps {
  session: MeResponse;
  onNavigate: (
    path:
      '/' | '/users' | '/products' | '/scale-configs' | '/stock' | '/settings',
  ) => void;
  onLogout: () => void;
  onUnauthorized: () => void;
}

export function ScaleConfigsPage({
  session,
  onNavigate,
  onLogout,
  onUnauthorized,
}: ScaleConfigsPageProps) {
  const isOwner = session.user.role === 'owner';
  const isManagerOrOwner =
    session.user.role === 'owner' || session.user.role === 'manager';

  const [loading, setLoading] = useState(true);
  const [featureDisabled, setFeatureDisabled] = useState(false);
  const [forbidden, setForbidden] = useState(!isManagerOrOwner);
  const [presets, setPresets] = useState<ScaleBarcodeConfigLike[]>([]);
  const [configs, setConfigs] = useState<ScaleConfigDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Learn from sample label state
  const [sampleBarcode, setSampleBarcode] = useState('');
  const [knownProductCode, setKnownProductCode] = useState('');
  const [inferValueType, setInferValueType] =
    useState<ScaleValueType>('weight');
  const [knownValueStr, setKnownValueStr] = useState('');
  const [inferName, setInferName] = useState('');
  const [inferring, setInferring] = useState(false);
  const [inferredResult, setInferredResult] =
    useState<InferScaleConfigResponse | null>(null);
  const [savingInferred, setSavingInferred] = useState(false);

  // Manual / preset create form state
  const [selectedPresetIdx, setSelectedPresetIdx] = useState('');
  const [manualName, setManualName] = useState('');
  const [prefix, setPrefix] = useState('20');
  const [barcodeLength, setBarcodeLength] = useState('13');
  const [productCodeLength, setProductCodeLength] = useState('5');
  const [manualValueType, setManualValueType] =
    useState<ScaleValueType>('weight');
  const [valueLength, setValueLength] = useState('5');
  const [valueDecimals, setValueDecimals] = useState('3');
  const [hasCheckDigit, setHasCheckDigit] = useState(true);
  const [creatingManual, setCreatingManual] = useState(false);

  useEffect(() => {
    if (!isManagerOrOwner) {
      return;
    }

    let cancelled = false;
    listStoreFeatures()
      .then(async (featuresRes) => {
        if (cancelled) return;
        const weighted = featuresRes.features.find(
          (f) => f.featureKey === 'weighted_items',
        );
        if (!weighted?.enabled) {
          setFeatureDisabled(true);
          return;
        }

        setFeatureDisabled(false);
        const [presetsRes, configsRes] = await Promise.all([
          getScalePresets(),
          listScaleConfigs(),
        ]);
        if (cancelled) return;
        setPresets(presetsRes.presets);
        setConfigs(configsRes.scaleConfigs);
        setForbidden(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        if (err instanceof ApiError && err.code === 'FEATURE_DISABLED') {
          setFeatureDisabled(true);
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

  function handlePresetChange(indexStr: string) {
    setSelectedPresetIdx(indexStr);
    if (indexStr === '') return;
    const preset = presets[Number(indexStr)];
    if (!preset) return;
    setManualName(preset.name);
    setPrefix(preset.prefix);
    setBarcodeLength(String(preset.barcodeLength));
    setProductCodeLength(String(preset.productCodeLength));
    setManualValueType(preset.valueType);
    setValueLength(String(preset.valueLength));
    setValueDecimals(String(preset.valueDecimals));
    setHasCheckDigit(preset.hasCheckDigit);
  }

  async function handleInferSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setInferredResult(null);
    setInferring(true);
    try {
      const res = await inferScaleConfig({
        sampleBarcode: sampleBarcode.trim(),
        knownProductCode: knownProductCode.trim(),
        valueType: inferValueType,
        knownValueStr: knownValueStr.trim(),
        ...(inferName.trim() ? { name: inferName.trim() } : {}),
      });
      setInferredResult(res);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      if (err instanceof ApiError && err.code === 'FEATURE_DISABLED') {
        setFeatureDisabled(true);
        return;
      }
      setError(formatApiErrorMessage(err));
    } finally {
      setInferring(false);
    }
  }

  async function handleSaveInferred() {
    if (!inferredResult) return;
    setError(null);
    setSuccessMsg(null);
    setSavingInferred(true);
    try {
      const { scaleConfig } = await createScaleConfig(inferredResult.config);
      setConfigs((prev) => [scaleConfig, ...prev]);
      setInferredResult(null);
      setSampleBarcode('');
      setKnownProductCode('');
      setKnownValueStr('');
      setInferName('');
      setSuccessMsg(ar.scaleConfigs.createdSuccess);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    } finally {
      setSavingInferred(false);
    }
  }

  async function handleManualCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const bLen = Number(barcodeLength);
    const pLen = Number(productCodeLength);
    const vLen = Number(valueLength);
    const vDec = Number(valueDecimals);

    if (
      !Number.isInteger(bLen) ||
      !Number.isInteger(pLen) ||
      !Number.isInteger(vLen) ||
      !Number.isInteger(vDec)
    ) {
      setError(ar.scaleConfigs.invalidNumbersError);
      return;
    }

    setCreatingManual(true);
    try {
      const { scaleConfig } = await createScaleConfig({
        name: manualName.trim(),
        prefix: prefix.trim(),
        barcodeLength: bLen,
        productCodeLength: pLen,
        valueType: manualValueType,
        valueLength: vLen,
        valueDecimals: vDec,
        hasCheckDigit,
        isActive: true,
      });
      setConfigs((prev) => [scaleConfig, ...prev]);
      setSuccessMsg(ar.scaleConfigs.createdSuccess);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    } finally {
      setCreatingManual(false);
    }
  }

  async function handleToggleActive(cfg: ScaleConfigDto) {
    setError(null);
    setSuccessMsg(null);
    try {
      const { scaleConfig } = await updateScaleConfig(cfg.id, {
        isActive: !cfg.isActive,
      });
      setConfigs((prev) =>
        prev.map((c) => (c.id === scaleConfig.id ? scaleConfig : c)),
      );
      setSuccessMsg(ar.scaleConfigs.updatedSuccess);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    }
  }

  async function handleDelete(id: string) {
    setError(null);
    setSuccessMsg(null);
    try {
      await deleteScaleConfig(id);
      setConfigs((prev) => prev.filter((c) => c.id !== id));
      setSuccessMsg(ar.scaleConfigs.deletedSuccess);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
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
        <nav className="topbar-actions" aria-label={ar.nav.scaleConfigs}>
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
              data-testid="nav-stock"
              onClick={() => onNavigate('/stock')}
            >
              {ar.nav.stock}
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

      {!loading && !forbidden && featureDisabled && (
        <section
          className="card alert-warning"
          role="alert"
          data-testid="weighted-items-disabled-notice"
        >
          <h1>{ar.scaleConfigs.disabledNoticeTitle}</h1>
          <p>{ar.scaleConfigs.disabledNoticeBody}</p>
          {isOwner && (
            <button
              type="button"
              className="btn-primary"
              data-testid="go-to-settings-link"
              onClick={() => onNavigate('/settings')}
            >
              {ar.scaleConfigs.goToSettingsCta}
            </button>
          )}
        </section>
      )}

      {!loading && !forbidden && !featureDisabled && (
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

          {/* Learn from a sample label */}
          <section className="card" data-testid="scale-infer-section">
            <h2>{ar.scaleConfigs.inferTitle}</h2>
            <p className="muted">{ar.scaleConfigs.inferSubtitle}</p>

            <form
              onSubmit={(e) => void handleInferSubmit(e)}
              className="form-grid"
            >
              <label className="field">
                <span>{ar.scaleConfigs.sampleBarcodeLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  data-testid="infer-sample-barcode"
                  placeholder={ar.scaleConfigs.sampleBarcodePlaceholder}
                  value={sampleBarcode}
                  onChange={(e) => setSampleBarcode(e.target.value)}
                  onKeyDown={createBarcodeInputKeyDownHandler((scanned) =>
                    setSampleBarcode(scanned),
                  )}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.scaleConfigs.knownProductCodeLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  data-testid="infer-product-code"
                  placeholder={ar.scaleConfigs.knownProductCodePlaceholder}
                  value={knownProductCode}
                  onChange={(e) => setKnownProductCode(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.scaleConfigs.valueTypeLabel}</span>
                <select
                  data-testid="infer-value-type"
                  value={inferValueType}
                  onChange={(e) =>
                    setInferValueType(e.target.value as ScaleValueType)
                  }
                >
                  <option value="weight">{ar.scaleValueTypes.weight}</option>
                  <option value="price">{ar.scaleValueTypes.price}</option>
                </select>
              </label>

              <label className="field">
                <span>{ar.scaleConfigs.knownValueLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  inputMode="decimal"
                  data-testid="infer-known-value"
                  placeholder={ar.scaleConfigs.knownValuePlaceholder}
                  value={knownValueStr}
                  onChange={(e) => setKnownValueStr(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.scaleConfigs.configNameLabel}</span>
                <input
                  type="text"
                  data-testid="infer-name"
                  placeholder={ar.scaleConfigs.configNamePlaceholder}
                  value={inferName}
                  onChange={(e) => setInferName(e.target.value)}
                />
              </label>

              <div className="form-actions">
                <button
                  type="submit"
                  className="btn-primary"
                  data-testid="infer-scale-btn"
                  disabled={inferring}
                >
                  {inferring
                    ? ar.scaleConfigs.inferring
                    : ar.scaleConfigs.inferSubmitBtn}
                </button>
              </div>
            </form>

            {inferredResult && (
              <div className="subsection" data-testid="infer-preview">
                <h3>{ar.scaleConfigs.previewTitle}</h3>
                <dl className="details-grid">
                  <div>
                    <dt>{ar.scaleConfigs.previewPrefix}</dt>
                    <dd dir="ltr">{inferredResult.config.prefix}</dd>
                  </div>
                  <div>
                    <dt>{ar.scaleConfigs.previewProductCodeLen}</dt>
                    <dd dir="ltr">{inferredResult.config.productCodeLength}</dd>
                  </div>
                  <div>
                    <dt>{ar.scaleConfigs.previewValueLen}</dt>
                    <dd dir="ltr">{inferredResult.config.valueLength}</dd>
                  </div>
                  <div>
                    <dt>{ar.scaleConfigs.previewDecimals}</dt>
                    <dd dir="ltr">{inferredResult.config.valueDecimals}</dd>
                  </div>
                  <div>
                    <dt>{ar.scaleConfigs.previewCheckDigit}</dt>
                    <dd>
                      {inferredResult.config.hasCheckDigit
                        ? ar.common.yes
                        : ar.common.no}
                    </dd>
                  </div>
                  <div>
                    <dt>{ar.scaleConfigs.previewParsedValue}</dt>
                    <dd dir="ltr">
                      {inferredResult.preview.valueType === 'weight'
                        ? inferredResult.preview.quantity
                        : `${formatPiastresToEgp(inferredResult.preview.pricePiastres)} ${ar.currency}`}
                    </dd>
                  </div>
                </dl>
                <button
                  type="button"
                  className="btn-primary"
                  data-testid="save-inferred-btn"
                  disabled={savingInferred}
                  onClick={() => void handleSaveInferred()}
                >
                  {savingInferred
                    ? ar.common.saving
                    : ar.scaleConfigs.saveInferredBtn}
                </button>
              </div>
            )}
          </section>

          {/* Presets & manual create */}
          <section className="card">
            <h2>{ar.scaleConfigs.manualCreateTitle}</h2>

            <div className="filter-bar">
              <label className="field span-full">
                <span>{ar.scaleConfigs.presetsTitle}</span>
                <select
                  data-testid="scale-preset-select"
                  value={selectedPresetIdx}
                  onChange={(e) => handlePresetChange(e.target.value)}
                >
                  <option value="">{ar.scaleConfigs.presetPlaceholder}</option>
                  {presets.map((p, idx) => (
                    <option key={`${p.prefix}-${idx}`} value={String(idx)}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <form
              onSubmit={(e) => void handleManualCreate(e)}
              className="form-grid"
            >
              <label className="field">
                <span>{ar.scaleConfigs.colName}</span>
                <input
                  type="text"
                  data-testid="scale-name-input"
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.scaleConfigs.prefixLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  data-testid="scale-prefix-input"
                  value={prefix}
                  onChange={(e) => setPrefix(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.scaleConfigs.barcodeLengthLabel}</span>
                <input
                  type="number"
                  dir="ltr"
                  min={8}
                  max={18}
                  data-testid="scale-barcode-length-input"
                  value={barcodeLength}
                  onChange={(e) => setBarcodeLength(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.scaleConfigs.productCodeLengthLabel}</span>
                <input
                  type="number"
                  dir="ltr"
                  min={1}
                  max={12}
                  data-testid="scale-product-code-length-input"
                  value={productCodeLength}
                  onChange={(e) => setProductCodeLength(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.scaleConfigs.valueTypeLabel}</span>
                <select
                  data-testid="scale-value-type-select"
                  value={manualValueType}
                  onChange={(e) =>
                    setManualValueType(e.target.value as ScaleValueType)
                  }
                >
                  <option value="weight">{ar.scaleValueTypes.weight}</option>
                  <option value="price">{ar.scaleValueTypes.price}</option>
                </select>
              </label>

              <label className="field">
                <span>{ar.scaleConfigs.valueLengthLabel}</span>
                <input
                  type="number"
                  dir="ltr"
                  min={1}
                  max={12}
                  data-testid="scale-value-length-input"
                  value={valueLength}
                  onChange={(e) => setValueLength(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.scaleConfigs.valueDecimalsLabel}</span>
                <input
                  type="number"
                  dir="ltr"
                  min={0}
                  max={4}
                  data-testid="scale-value-decimals-input"
                  value={valueDecimals}
                  onChange={(e) => setValueDecimals(e.target.value)}
                  required
                />
              </label>

              <label className="checkbox-field">
                <input
                  type="checkbox"
                  data-testid="scale-check-digit-checkbox"
                  checked={hasCheckDigit}
                  onChange={(e) => setHasCheckDigit(e.target.checked)}
                />
                <span>{ar.scaleConfigs.hasCheckDigitLabel}</span>
              </label>

              <div className="form-actions">
                <button
                  type="submit"
                  className="btn-primary"
                  data-testid="scale-create-btn"
                  disabled={creatingManual}
                >
                  {creatingManual
                    ? ar.common.saving
                    : ar.scaleConfigs.createSubmitBtn}
                </button>
              </div>
            </form>
          </section>

          {/* Existing configs table */}
          <section className="card">
            <h2>{ar.scaleConfigs.listTitle}</h2>
            {configs.length === 0 ? (
              <p className="muted">{ar.scaleConfigs.emptyList}</p>
            ) : (
              <div className="table-wrap">
                <table data-testid="scale-configs-table">
                  <thead>
                    <tr>
                      <th>{ar.scaleConfigs.colName}</th>
                      <th>{ar.scaleConfigs.colPrefix}</th>
                      <th>{ar.scaleConfigs.colLayout}</th>
                      <th>{ar.scaleConfigs.colType}</th>
                      <th>{ar.scaleConfigs.colStatus}</th>
                      <th>{ar.common.actions}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {configs.map((cfg) => (
                      <tr key={cfg.id} data-testid={`scale-row-${cfg.prefix}`}>
                        <td>{cfg.name}</td>
                        <td dir="ltr">{cfg.prefix}</td>
                        <td dir="ltr">
                          {cfg.barcodeLength} ({cfg.prefix.length}+
                          {cfg.productCodeLength}+{cfg.valueLength}
                          {cfg.hasCheckDigit ? '+1' : ''})
                        </td>
                        <td>
                          {ar.scaleValueTypes[cfg.valueType]} (
                          {cfg.valueDecimals})
                        </td>
                        <td>
                          <span
                            className={
                              cfg.isActive ? 'status-active' : 'status-inactive'
                            }
                          >
                            {cfg.isActive
                              ? ar.common.active
                              : ar.common.inactive}
                          </span>
                        </td>
                        <td>
                          <div className="inline-actions">
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              data-testid={`toggle-scale-${cfg.id}`}
                              onClick={() => void handleToggleActive(cfg)}
                            >
                              {cfg.isActive
                                ? ar.scaleConfigs.deactivateBtn
                                : ar.scaleConfigs.activateBtn}
                            </button>
                            <button
                              type="button"
                              className="btn-danger btn-sm"
                              data-testid={`delete-scale-${cfg.id}`}
                              onClick={() => void handleDelete(cfg.id)}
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
