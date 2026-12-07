import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  bigintToSafeInt,
  calculateLineTotalPiastres,
  deriveQuantityMilliFromPricePiastres,
  formatMilli,
  isValidQuantityString,
  parseQuantityToMilli,
  positiveDbQuantityStringSchema,
  safeIntToBigInt,
  type CreateSaleItemInput,
  type CreateSalePaymentInput,
  type MeResponse,
  type ProductUnitType,
  type SaleDto,
  type SaleManagerDto,
  type ScaleValueType,
  type ShiftDto,
  type StoreSettingsDto,
  type UserRole,
} from '@codro/shared';
import {
  ar,
  formatBpsToPercent,
  formatPiastresToEgp,
  parseEgpToPiastres,
} from '../i18n/ar.ts';
import {
  ApiError,
  createSale,
  formatApiErrorMessage,
  getCurrentShift,
  getSale,
  getStoreSettings,
  listProducts,
  listSales,
  listStoreFeatures,
  lookupBarcode,
  openShift,
  type ProductDto,
} from '../lib/api.ts';
import {
  createBarcodeInputKeyDownHandler,
  useBarcodeScanner,
} from '../lib/scanner.ts';

export type PosNavTarget =
  | '/'
  | '/pos'
  | '/users'
  | '/products'
  | '/scale-configs'
  | '/stock'
  | '/settings';

interface PosPageProps {
  session: MeResponse;
  onNavigate: (path: PosNavTarget) => void;
  onLogout: () => void;
  onUnauthorized: () => void;
}

type PosPaymentMethodChoice = 'cash' | 'card' | 'mixed';

interface UnitCartLine {
  id: string;
  kind: 'unit';
  productId: string;
  nameAr: string;
  unitType: ProductUnitType;
  barcode?: string;
  packQuantity: string;
  scanCount: number;
  unitPricePiastres: number;
  discountInput: string;
}

interface WeightCartLine {
  id: string;
  kind: 'weight';
  productId: string;
  nameAr: string;
  unitType: ProductUnitType;
  barcode?: string;
  quantity: string;
  unitPricePiastres: number;
  lineTotalPiastres: number;
  discountInput: string;
}

interface ScaleCartLine {
  id: string;
  kind: 'scale';
  productId: string;
  nameAr: string;
  unitType: ProductUnitType;
  scaleBarcode: string;
  scaleValueType: ScaleValueType;
  quantity: string;
  unitPricePiastres: number;
  lineTotalPiastres: number;
  discountInput: string;
}

type CartLine = UnitCartLine | WeightCartLine | ScaleCartLine;

interface PendingWeightTarget {
  product: ProductDto;
  barcode?: string;
}

let lineSequenceCounter = 0;

function nextLineId(): string {
  lineSequenceCounter += 1;
  return `line-${lineSequenceCounter}`;
}

function generateIdempotencyKey(): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function parseOptionalEgpInput(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === '') {
    return 0;
  }
  return parseEgpToPiastres(trimmed);
}

function computeUnitLineGrossPiastres(line: UnitCartLine): number {
  const packMilli = parseQuantityToMilli(line.packQuantity);
  const totalQtyMilli = BigInt(line.scanCount) * packMilli;
  return bigintToSafeInt(
    calculateLineTotalPiastres(
      totalQtyMilli,
      safeIntToBigInt(line.unitPricePiastres),
    ),
  );
}

function getLineGrossPiastres(line: CartLine): number {
  if (line.kind === 'unit') {
    return computeUnitLineGrossPiastres(line);
  }
  return line.lineTotalPiastres;
}

function isManagerSale(sale: SaleDto, role: UserRole): sale is SaleManagerDto {
  return (
    role !== 'cashier' &&
    'totalCostPiastres' in sale &&
    'grossProfitPiastres' in sale
  );
}

export function PosPage({
  session,
  onNavigate,
  onLogout,
  onUnauthorized,
}: PosPageProps) {
  const isOwner = session.user.role === 'owner';
  const isManagerOrOwner =
    session.user.role === 'owner' || session.user.role === 'manager';

  const [loading, setLoading] = useState(true);
  const [shiftLoaded, setShiftLoaded] = useState(false);
  const [shift, setShift] = useState<ShiftDto | null>(null);
  const [weightedItemsEnabled, setWeightedItemsEnabled] = useState(false);
  const [settings, setSettings] = useState<StoreSettingsDto | null>(null);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Shift open gate state
  const [openingCashEgp, setOpeningCashEgp] = useState('0.00');
  const [openingShift, setOpeningShift] = useState(false);

  // Barcode & picker state
  const [barcodeInput, setBarcodeInput] = useState('');
  const [lookingUpBarcode, setLookingUpBarcode] = useState(false);
  const [productSearch, setProductSearch] = useState('');
  const [selectedProductId, setSelectedProductId] = useState('');

  // Manual weight modal state
  const [pendingWeightTarget, setPendingWeightTarget] =
    useState<PendingWeightTarget | null>(null);
  const [manualWeightInput, setManualWeightInput] = useState('');
  const [weightModalError, setWeightModalError] = useState<string | null>(null);

  // Cart & discount state
  const [cart, setCart] = useState<CartLine[]>([]);
  const [cartDiscountInput, setCartDiscountInput] = useState('0.00');

  // Payment state
  const [paymentMethod, setPaymentMethod] =
    useState<PosPaymentMethodChoice>('cash');
  const [cashAmountEgp, setCashAmountEgp] = useState('0.00');
  const [cardAmountEgp, setCardAmountEgp] = useState('0.00');
  const [cardRef, setCardRef] = useState('');
  const [submittingSale, setSubmittingSale] = useState(false);

  // Receipt & shift sales history state
  const [completedSale, setCompletedSale] = useState<{
    sale: SaleDto;
    idempotentReplay: boolean;
  } | null>(null);
  const [shiftSales, setShiftSales] = useState<SaleDto[] | null>(null);
  const [loadingShiftSales, setLoadingShiftSales] = useState(false);

  const activeIdempotencyKeyRef = useRef<string>(generateIdempotencyKey());
  const inFlightSalePromiseRef = useRef<Promise<void> | null>(null);

  const regenerateIdempotencyKey = useCallback(() => {
    activeIdempotencyKeyRef.current = generateIdempotencyKey();
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([
      getCurrentShift(),
      listStoreFeatures(),
      getStoreSettings(),
      listProducts(),
    ])
      .then(([shiftRes, featRes, settingsRes, prodRes]) => {
        if (cancelled) return;

        const rejectedStatuses = [
          shiftRes,
          featRes,
          settingsRes,
          prodRes,
        ].filter(
          (res): res is PromiseRejectedResult => res.status === 'rejected',
        );

        for (const rej of rejectedStatuses) {
          if (rej.reason instanceof ApiError && rej.reason.status === 401) {
            onUnauthorized();
            return;
          }
        }

        if (shiftRes.status === 'fulfilled') {
          setShift(shiftRes.value.shift);
          setShiftLoaded(true);
        } else {
          setError(formatApiErrorMessage(shiftRes.reason));
        }

        if (featRes.status === 'fulfilled') {
          const weighted = featRes.value.features.find(
            (f) => f.featureKey === 'weighted_items',
          );
          setWeightedItemsEnabled(Boolean(weighted?.enabled));
        } else if (shiftRes.status === 'fulfilled') {
          setError((prev) => prev ?? formatApiErrorMessage(featRes.reason));
        }

        if (settingsRes.status === 'fulfilled') {
          setSettings(settingsRes.value.settings);
        } else if (shiftRes.status === 'fulfilled') {
          setError((prev) => prev ?? formatApiErrorMessage(settingsRes.reason));
        }

        if (prodRes.status === 'fulfilled') {
          setProducts(prodRes.value.products);
        } else if (shiftRes.status === 'fulfilled') {
          setError((prev) => prev ?? formatApiErrorMessage(prodRes.reason));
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

  const maxCashierDiscountBps = settings?.maxCashierDiscountBps ?? 0;
  const discountAllowed =
    session.user.role !== 'cashier' || maxCashierDiscountBps > 0;

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) {
      return products;
    }
    return products.filter((p) => {
      if (p.nameAr.toLowerCase().includes(q)) return true;
      if (p.nameEn && p.nameEn.toLowerCase().includes(q)) return true;
      if (p.sku.toLowerCase().includes(q)) return true;
      return p.barcodes.some((b) => b.barcode.toLowerCase().includes(q));
    });
  }, [productSearch, products]);

  const activeSelectedProductId = filteredProducts.some(
    (p) => p.id === selectedProductId,
  )
    ? selectedProductId
    : '';

  const totals = useMemo(() => {
    let subtotal = 0n;
    let lineDiscounts = 0n;
    let hasInvalidLineDiscount = false;
    let hasLineDiscountExceedingTotal = false;

    for (const line of cart) {
      const gross = safeIntToBigInt(getLineGrossPiastres(line));
      subtotal += gross;

      if (discountAllowed) {
        const parsedLineDiscount = parseOptionalEgpInput(line.discountInput);
        if (parsedLineDiscount === null) {
          hasInvalidLineDiscount = true;
        } else {
          const discBigInt = safeIntToBigInt(parsedLineDiscount);
          if (discBigInt > gross) {
            hasLineDiscountExceedingTotal = true;
          }
          lineDiscounts += discBigInt;
        }
      }
    }

    const parsedCartDiscount = discountAllowed
      ? parseOptionalEgpInput(cartDiscountInput)
      : 0;
    const hasInvalidCartDiscount = parsedCartDiscount === null;
    const cartDiscount =
      parsedCartDiscount !== null ? safeIntToBigInt(parsedCartDiscount) : 0n;

    const totalDiscounts = lineDiscounts + cartDiscount;
    const hasDiscountExceedingSubtotal = totalDiscounts > subtotal;
    const rawTotal = subtotal - totalDiscounts;
    const total = rawTotal > 0n ? rawTotal : 0n;

    const parsedCash =
      paymentMethod === 'card' ? 0 : parseOptionalEgpInput(cashAmountEgp);
    const parsedCard =
      paymentMethod === 'cash' ? 0 : parseOptionalEgpInput(cardAmountEgp);
    const hasInvalidPaymentInput = parsedCash === null || parsedCard === null;

    const paid =
      (parsedCash !== null ? safeIntToBigInt(parsedCash) : 0n) +
      (parsedCard !== null ? safeIntToBigInt(parsedCard) : 0n);

    const change = paid > total ? paid - total : 0n;
    const remaining = total > paid ? total - paid : 0n;

    return {
      subtotalPiastres: bigintToSafeInt(subtotal),
      lineDiscountsPiastres: bigintToSafeInt(lineDiscounts),
      cartDiscountPiastres: parsedCartDiscount,
      totalDiscountsPiastres: bigintToSafeInt(totalDiscounts),
      totalPiastres: bigintToSafeInt(total),
      cashPiastres: parsedCash,
      cardPiastres: parsedCard,
      paidPiastres: bigintToSafeInt(paid),
      changePiastres: bigintToSafeInt(change),
      remainingPiastres: bigintToSafeInt(remaining),
      hasInvalidLineDiscount,
      hasLineDiscountExceedingTotal,
      hasInvalidCartDiscount,
      hasDiscountExceedingSubtotal,
      hasInvalidPaymentInput,
    };
  }, [
    cardAmountEgp,
    cart,
    cartDiscountInput,
    cashAmountEgp,
    discountAllowed,
    paymentMethod,
  ]);

  const weightPreviewTotalPiastres = useMemo(() => {
    if (!pendingWeightTarget) return null;
    const trimmed = manualWeightInput.trim();
    if (!isValidQuantityString(trimmed)) return null;
    const qtyMilli = parseQuantityToMilli(trimmed);
    if (qtyMilli <= 0n) return null;
    return bigintToSafeInt(
      calculateLineTotalPiastres(
        qtyMilli,
        safeIntToBigInt(pendingWeightTarget.product.sellingPricePiastres),
      ),
    );
  }, [manualWeightInput, pendingWeightTarget]);

  const addUnitProductToCart = useCallback(
    (product: ProductDto, packQuantity = '1.000', matchedBarcode?: string) => {
      regenerateIdempotencyKey();
      setCart((prev) => {
        const existingIndex = prev.findIndex(
          (line): line is UnitCartLine =>
            line.kind === 'unit' &&
            line.productId === product.id &&
            (line.barcode ?? '') === (matchedBarcode ?? ''),
        );
        if (existingIndex !== -1) {
          return prev.map((line, idx) =>
            idx === existingIndex && line.kind === 'unit'
              ? { ...line, scanCount: line.scanCount + 1 }
              : line,
          );
        }
        const nextLine: UnitCartLine = {
          id: nextLineId(),
          kind: 'unit',
          productId: product.id,
          nameAr: product.nameAr,
          unitType: product.unitType,
          packQuantity,
          scanCount: 1,
          unitPricePiastres: product.sellingPricePiastres,
          discountInput: '0.00',
          ...(matchedBarcode ? { barcode: matchedBarcode } : {}),
        };
        return [...prev, nextLine];
      });
    },
    [regenerateIdempotencyKey],
  );

  const openWeightModalForProduct = useCallback(
    (product: ProductDto, barcode?: string) => {
      if (!weightedItemsEnabled) {
        setError(ar.pos.weightedDisabledError);
        return;
      }
      setError(null);
      setManualWeightInput('');
      setWeightModalError(null);
      setPendingWeightTarget({
        product,
        ...(barcode ? { barcode } : {}),
      });
    },
    [weightedItemsEnabled],
  );

  const handleBarcodeLookup = useCallback(
    async (rawBarcode: string) => {
      const code = rawBarcode.trim();
      if (!code || shift === null || completedSale !== null) {
        return;
      }

      setError(null);
      setLookingUpBarcode(true);
      try {
        const res = await lookupBarcode(code);

        if (res.kind === 'product') {
          if (res.product.soldBy === 'weight') {
            openWeightModalForProduct(
              res.product,
              res.packQuantity === '1.000'
                ? res.matchedBarcode.barcode
                : undefined,
            );
            setBarcodeInput('');
            return;
          }

          addUnitProductToCart(
            res.product,
            res.packQuantity,
            res.matchedBarcode.barcode,
          );
          setBarcodeInput('');
          return;
        }

        if (!weightedItemsEnabled) {
          setError(ar.errors.FEATURE_DISABLED);
          return;
        }

        let displayQuantity: string;
        let lineTotalPiastres: number;

        if (res.parsed.valueType === 'weight') {
          const qtyMilli = safeIntToBigInt(res.parsed.quantityMilli);
          if (qtyMilli <= 0n) {
            setError(ar.pos.invalidWeightError);
            return;
          }
          displayQuantity = res.parsed.quantity;
          lineTotalPiastres = bigintToSafeInt(
            calculateLineTotalPiastres(
              qtyMilli,
              safeIntToBigInt(res.product.sellingPricePiastres),
            ),
          );
        } else {
          const pricePiastres = safeIntToBigInt(res.parsed.pricePiastres);
          const unitPricePiastres = safeIntToBigInt(
            res.product.sellingPricePiastres,
          );
          if (pricePiastres <= 0n || unitPricePiastres <= 0n) {
            setError(ar.pos.invalidWeightError);
            return;
          }
          const qtyMilli = deriveQuantityMilliFromPricePiastres(
            pricePiastres,
            unitPricePiastres,
          );
          displayQuantity = formatMilli(qtyMilli);
          lineTotalPiastres = res.parsed.pricePiastres;
        }

        regenerateIdempotencyKey();
        const scaleLine: ScaleCartLine = {
          id: nextLineId(),
          kind: 'scale',
          productId: res.product.id,
          nameAr: res.product.nameAr,
          unitType: res.product.unitType,
          scaleBarcode: res.parsed.barcode ?? code,
          scaleValueType: res.parsed.valueType,
          quantity: displayQuantity,
          unitPricePiastres: res.product.sellingPricePiastres,
          lineTotalPiastres,
          discountInput: '0.00',
        };
        setCart((prev) => [...prev, scaleLine]);
        setBarcodeInput('');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(formatApiErrorMessage(err));
      } finally {
        setLookingUpBarcode(false);
      }
    },
    [
      addUnitProductToCart,
      completedSale,
      onUnauthorized,
      openWeightModalForProduct,
      regenerateIdempotencyKey,
      shift,
      weightedItemsEnabled,
    ],
  );

  useBarcodeScanner({
    onScan: (barcode) => {
      void handleBarcodeLookup(barcode);
    },
    enabled:
      shift !== null && pendingWeightTarget === null && completedSale === null,
  });

  async function handleOpenShiftSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const parsedOpeningCash = parseEgpToPiastres(openingCashEgp);
    if (parsedOpeningCash === null) {
      setError(ar.pos.invalidOpeningCash);
      return;
    }

    setOpeningShift(true);
    try {
      const res = await openShift({
        openingCashPiastres: parsedOpeningCash,
      });
      setShift(res.shift);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      if (err instanceof ApiError && err.code === 'SHIFT_ALREADY_OPEN') {
        try {
          const current = await getCurrentShift();
          if (current.shift) {
            setShift(current.shift);
            return;
          }
        } catch {
          // Keep original SHIFT_ALREADY_OPEN message below
        }
      }
      setError(formatApiErrorMessage(err));
    } finally {
      setOpeningShift(false);
    }
  }

  function handleAddSelectedProduct() {
    if (!activeSelectedProductId) return;
    const product = products.find((p) => p.id === activeSelectedProductId);
    if (!product) return;

    setError(null);
    if (product.soldBy === 'weight') {
      openWeightModalForProduct(product);
      return;
    }
    addUnitProductToCart(product, '1.000');
  }

  function handleConfirmManualWeight(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pendingWeightTarget) return;

    const trimmed = manualWeightInput.trim();
    if (!positiveDbQuantityStringSchema.safeParse(trimmed).success) {
      setWeightModalError(ar.pos.invalidWeightError);
      return;
    }

    const weightMilli = parseQuantityToMilli(trimmed);
    const normalizedQuantity = formatMilli(weightMilli);
    const lineTotalPiastres = bigintToSafeInt(
      calculateLineTotalPiastres(
        weightMilli,
        safeIntToBigInt(pendingWeightTarget.product.sellingPricePiastres),
      ),
    );

    regenerateIdempotencyKey();
    const weightLine: WeightCartLine = {
      id: nextLineId(),
      kind: 'weight',
      productId: pendingWeightTarget.product.id,
      nameAr: pendingWeightTarget.product.nameAr,
      unitType: pendingWeightTarget.product.unitType,
      quantity: normalizedQuantity,
      unitPricePiastres: pendingWeightTarget.product.sellingPricePiastres,
      lineTotalPiastres,
      discountInput: '0.00',
      ...(pendingWeightTarget.barcode
        ? { barcode: pendingWeightTarget.barcode }
        : {}),
    };

    setCart((prev) => [...prev, weightLine]);
    setPendingWeightTarget(null);
    setManualWeightInput('');
    setWeightModalError(null);
  }

  function handleUpdateUnitQty(lineId: string, delta: number) {
    regenerateIdempotencyKey();
    setCart((prev) =>
      prev.map((line) => {
        if (line.id !== lineId || line.kind !== 'unit') return line;
        const nextCount = line.scanCount + delta;
        if (nextCount < 1) return line;
        return { ...line, scanCount: nextCount };
      }),
    );
  }

  function handleUpdateLineDiscount(lineId: string, value: string) {
    regenerateIdempotencyKey();
    setCart((prev) =>
      prev.map((line) =>
        line.id === lineId ? { ...line, discountInput: value } : line,
      ),
    );
  }

  function handleRemoveLine(lineId: string) {
    regenerateIdempotencyKey();
    setCart((prev) => prev.filter((line) => line.id !== lineId));
  }

  function handleCartDiscountChange(value: string) {
    regenerateIdempotencyKey();
    setCartDiscountInput(value);
  }

  function handlePaymentMethodChange(nextMethod: PosPaymentMethodChoice) {
    regenerateIdempotencyKey();
    setPaymentMethod(nextMethod);
  }

  function handleCashAmountChange(value: string) {
    regenerateIdempotencyKey();
    setCashAmountEgp(value);
  }

  function handleCardAmountChange(value: string) {
    regenerateIdempotencyKey();
    setCardAmountEgp(value);
  }

  function handleCardRefChange(value: string) {
    regenerateIdempotencyKey();
    setCardRef(value);
  }

  function handleExactCash() {
    regenerateIdempotencyKey();
    setPaymentMethod('cash');
    setCashAmountEgp(formatPiastresToEgp(totals.totalPiastres));
    setCardAmountEgp('0.00');
    setCardRef('');
  }

  function handleNewSale() {
    regenerateIdempotencyKey();
    setCompletedSale(null);
    setCart([]);
    setCartDiscountInput('0.00');
    setPaymentMethod('cash');
    setCashAmountEgp('0.00');
    setCardAmountEgp('0.00');
    setCardRef('');
    setBarcodeInput('');
    setError(null);
  }

  async function handleCheckout() {
    if (inFlightSalePromiseRef.current !== null) {
      return inFlightSalePromiseRef.current;
    }

    if (cart.length === 0) {
      return;
    }

    setError(null);

    if (totals.hasInvalidLineDiscount || totals.hasInvalidCartDiscount) {
      setError(ar.pos.invalidAmountError);
      return;
    }
    if (totals.hasLineDiscountExceedingTotal) {
      setError(ar.pos.lineDiscountExceedsTotalError);
      return;
    }
    if (totals.hasDiscountExceedingSubtotal) {
      setError(ar.pos.discountExceedsSubtotalError);
      return;
    }
    if (totals.hasInvalidPaymentInput) {
      setError(ar.pos.invalidAmountError);
      return;
    }

    const items: CreateSaleItemInput[] = cart.map((line) => {
      const parsedDiscount = discountAllowed
        ? (parseOptionalEgpInput(line.discountInput) ?? 0)
        : 0;
      const discountPart =
        parsedDiscount > 0 ? { discountPiastres: parsedDiscount } : {};

      if (line.kind === 'scale') {
        return {
          productId: line.productId,
          scaleBarcode: line.scaleBarcode,
          ...discountPart,
        };
      }

      if (line.kind === 'weight') {
        return {
          productId: line.productId,
          quantity: line.quantity,
          ...(line.barcode ? { barcode: line.barcode } : {}),
          ...discountPart,
        };
      }

      return {
        productId: line.productId,
        quantity: String(line.scanCount),
        ...(line.barcode ? { barcode: line.barcode } : {}),
        ...discountPart,
      };
    });

    const payments: CreateSalePaymentInput[] = [];
    if (
      paymentMethod !== 'card' &&
      totals.cashPiastres !== null &&
      totals.cashPiastres > 0
    ) {
      payments.push({
        method: 'cash',
        amountPiastres: totals.cashPiastres,
      });
    }
    if (
      paymentMethod !== 'cash' &&
      totals.cardPiastres !== null &&
      totals.cardPiastres > 0
    ) {
      const trimmedRef = cardRef.trim();
      payments.push({
        method: 'card',
        amountPiastres: totals.cardPiastres,
        ...(trimmedRef ? { reference: trimmedRef } : {}),
      });
    }

    const cartDiscountPiastres =
      discountAllowed &&
      totals.cartDiscountPiastres !== null &&
      totals.cartDiscountPiastres > 0
        ? totals.cartDiscountPiastres
        : undefined;

    const payload = {
      idempotencyKey: activeIdempotencyKeyRef.current,
      items,
      ...(cartDiscountPiastres !== undefined ? { cartDiscountPiastres } : {}),
      payments,
    };

    const runSale = async () => {
      setSubmittingSale(true);
      try {
        const res = await createSale(payload);
        setCompletedSale({
          sale: res.sale,
          idempotentReplay: res.idempotentReplay,
        });
        setShiftSales((prev) => {
          if (!prev) return prev;
          const exists = prev.some((s) => s.id === res.sale.id);
          return exists ? prev : [res.sale, ...prev];
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        if (err instanceof ApiError && err.code === 'SHIFT_NOT_OPEN') {
          setShift(null);
        }
        setError(formatApiErrorMessage(err));
      } finally {
        setSubmittingSale(false);
        inFlightSalePromiseRef.current = null;
      }
    };

    const promise = runSale();
    inFlightSalePromiseRef.current = promise;
    return promise;
  }

  async function handleLoadShiftSales() {
    if (!shift) return;
    setError(null);
    setLoadingShiftSales(true);
    try {
      const res = await listSales({ shiftId: shift.id, limit: 20 });
      setShiftSales(res.sales);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    } finally {
      setLoadingShiftSales(false);
    }
  }

  async function handleInspectSale(saleId: string) {
    setError(null);
    try {
      const res = await getSale(saleId);
      setCompletedSale({ sale: res.sale, idempotentReplay: false });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    }
  }

  return (
    <main className="page-shell pos-shell" dir="rtl">
      <header className="topbar">
        <div>
          <strong>{ar.appName}</strong>
          <span className="sep">•</span>
          <span>{session.store.nameAr}</span>
          {shift && (
            <>
              <span className="sep">•</span>
              <span className="badge" data-testid="pos-active-shift-badge">
                {ar.pos.activeShiftBadge} ({ar.pos.shiftOpeningCashPrefix}{' '}
                <span dir="ltr">
                  {formatPiastresToEgp(shift.openingCashPiastres)}
                </span>{' '}
                {ar.currency})
              </span>
            </>
          )}
        </div>
        <nav className="topbar-actions" aria-label={ar.nav.pos}>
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

      {error && (
        <div role="alert" className="alert-error" data-testid="pos-error-alert">
          {error}
        </div>
      )}

      {loading && <div className="card">{ar.loading}</div>}

      {!loading && shiftLoaded && shift === null && (
        <section className="card login-card" style={{ margin: '0 auto' }}>
          <div className="card-header">
            <h1>{ar.pos.openShiftTitle}</h1>
            <p className="muted">{ar.pos.openShiftSubtitle}</p>
          </div>
          <form
            className="form-stack"
            data-testid="open-shift-form"
            onSubmit={(e) => void handleOpenShiftSubmit(e)}
          >
            <label className="field">
              <span>{ar.pos.openingCashLabel}</span>
              <input
                type="text"
                dir="ltr"
                inputMode="decimal"
                data-testid="shift-opening-cash-input"
                value={openingCashEgp}
                onChange={(e) => setOpeningCashEgp(e.target.value)}
                required
              />
            </label>
            <button
              type="submit"
              className="btn-primary"
              data-testid="open-shift-submit"
              disabled={openingShift}
            >
              {openingShift ? ar.pos.openingShift : ar.pos.openShiftSubmit}
            </button>
          </form>
        </section>
      )}

      {!loading && shift !== null && completedSale !== null && (
        <section
          className="card pos-receipt-card"
          data-testid="pos-receipt-card"
        >
          <div className="section-header">
            <h1>{ar.pos.receiptTitle}</h1>
            <button
              type="button"
              className="btn-primary"
              data-testid="pos-new-sale-btn"
              onClick={handleNewSale}
            >
              {ar.pos.newSaleBtn}
            </button>
          </div>

          {completedSale.idempotentReplay && (
            <div className="pos-notice-info" role="status">
              {ar.pos.idempotentReplayNotice}
            </div>
          )}

          <div className="pos-receipt-header-text">
            <strong>{session.store.nameAr}</strong>
            {settings?.receiptHeaderAr && (
              <div className="muted small-text">{settings.receiptHeaderAr}</div>
            )}
          </div>

          <dl className="details-grid">
            <div>
              <dt>{ar.pos.invoiceNumberLabel}</dt>
              <dd dir="ltr" data-testid="pos-receipt-invoice-number">
                #{completedSale.sale.invoiceNumber}
              </dd>
            </div>
            <div>
              <dt>{ar.pos.receiptPaymentMethodLabel}</dt>
              <dd>
                {ar.pos.salePaymentMethods[completedSale.sale.paymentMethod]}
              </dd>
            </div>
            <div>
              <dt>{ar.pos.receiptDateLabel}</dt>
              <dd dir="ltr">
                {new Date(completedSale.sale.createdAt).toLocaleString('ar-EG')}
              </dd>
            </div>
          </dl>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{ar.pos.colProduct}</th>
                  <th>{ar.pos.colQuantity}</th>
                  <th>{ar.pos.colUnitPrice}</th>
                  <th>{ar.pos.colLineDiscount}</th>
                  <th>{ar.pos.colLineTotal}</th>
                </tr>
              </thead>
              <tbody>
                {completedSale.sale.items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <div>{item.productNameSnapshotAr}</div>
                      {item.barcodeSnapshot && (
                        <div className="muted small-text" dir="ltr">
                          {item.barcodeSnapshot}
                        </div>
                      )}
                    </td>
                    <td dir="ltr">{item.quantity}</td>
                    <td dir="ltr">
                      {formatPiastresToEgp(item.unitPricePiastres)}
                    </td>
                    <td dir="ltr">
                      {formatPiastresToEgp(item.discountPiastres)}
                    </td>
                    <td dir="ltr">
                      {formatPiastresToEgp(item.lineTotalPiastres)}{' '}
                      {ar.currency}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="pos-summary-box">
            <div className="pos-total-row">
              <span>{ar.pos.receiptSubtotalLabel}</span>
              <span dir="ltr">
                {formatPiastresToEgp(completedSale.sale.subtotalPiastres)}{' '}
                {ar.currency}
              </span>
            </div>
            {completedSale.sale.discountPiastres > 0 && (
              <div className="pos-total-row">
                <span>{ar.pos.receiptDiscountLabel}</span>
                <span dir="ltr">
                  -{formatPiastresToEgp(completedSale.sale.discountPiastres)}{' '}
                  {ar.currency}
                </span>
              </div>
            )}
            <div className="pos-total-row pos-grand-total">
              <span>{ar.pos.receiptTotalLabel}</span>
              <span dir="ltr" data-testid="pos-receipt-total">
                {formatPiastresToEgp(completedSale.sale.totalPiastres)}{' '}
                {ar.currency}
              </span>
            </div>
            <div className="pos-total-row">
              <span>{ar.pos.receiptPaidLabel}</span>
              <span dir="ltr" data-testid="pos-receipt-paid">
                {formatPiastresToEgp(completedSale.sale.paidPiastres)}{' '}
                {ar.currency}
              </span>
            </div>
            <div className="pos-total-row pos-change-row">
              <span>{ar.pos.receiptChangeLabel}</span>
              <span dir="ltr" data-testid="pos-receipt-change">
                {formatPiastresToEgp(completedSale.sale.changePiastres)}{' '}
                {ar.currency}
              </span>
            </div>
          </div>

          {completedSale.sale.payments.length > 0 && (
            <div className="subsection">
              <h2>{ar.pos.receiptPaymentsTitle}</h2>
              <ul className="simple-list">
                {completedSale.sale.payments.map((payment) => (
                  <li key={payment.id} className="list-row">
                    <span>
                      {ar.pos.salePaymentMethods[payment.method]}
                      {payment.reference ? ` (${payment.reference})` : ''}
                    </span>
                    <strong dir="ltr">
                      {formatPiastresToEgp(payment.amountPiastres)}{' '}
                      {ar.currency}
                    </strong>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {isManagerSale(completedSale.sale, session.user.role) && (
            <div
              className="pos-manager-summary"
              data-testid="pos-receipt-manager-summary"
            >
              <div className="pos-total-row">
                <span>{ar.pos.receiptManagerCostLabel}</span>
                <span dir="ltr">
                  {formatPiastresToEgp(completedSale.sale.totalCostPiastres)}{' '}
                  {ar.currency}
                </span>
              </div>
              <div className="pos-total-row">
                <strong>{ar.pos.grossProfitDisclaimer}</strong>
                <strong dir="ltr">
                  {formatPiastresToEgp(completedSale.sale.grossProfitPiastres)}{' '}
                  {ar.currency}
                </strong>
              </div>
            </div>
          )}

          {settings?.receiptFooterAr && (
            <div className="pos-receipt-footer-text muted small-text">
              {settings.receiptFooterAr}
            </div>
          )}
        </section>
      )}

      {!loading && shift !== null && completedSale === null && (
        <div className="stack-lg">
          <div className="pos-layout">
            <section className="card">
              <div className="section-header">
                <h1>{ar.pos.title}</h1>
              </div>

              <div
                className="subsection"
                style={{ marginTop: 0, paddingTop: 0, borderTop: 'none' }}
              >
                <h2>{ar.pos.scanSectionTitle}</h2>
                <div className="filter-bar">
                  <input
                    type="text"
                    dir="ltr"
                    className="search-input"
                    aria-label={ar.pos.barcodeLabel}
                    data-testid="pos-barcode-input"
                    value={barcodeInput}
                    onChange={(e) => setBarcodeInput(e.target.value)}
                    placeholder={ar.pos.barcodePlaceholder}
                    onKeyDown={(event) =>
                      createBarcodeInputKeyDownHandler((scanned) => {
                        void handleBarcodeLookup(scanned);
                      })(event)
                    }
                  />
                  <button
                    type="button"
                    className="btn-primary"
                    data-testid="pos-barcode-submit-btn"
                    disabled={lookingUpBarcode}
                    onClick={() => void handleBarcodeLookup(barcodeInput)}
                  >
                    {ar.pos.barcodeLookupBtn}
                  </button>
                </div>

                <div className="filter-bar">
                  <input
                    type="search"
                    className="search-input"
                    aria-label={ar.pos.productSearchLabel}
                    data-testid="pos-product-search"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder={ar.pos.productSearchPlaceholder}
                  />
                  <select
                    aria-label={ar.pos.productSelectLabel}
                    data-testid="pos-add-product-select"
                    value={activeSelectedProductId}
                    onChange={(e) => setSelectedProductId(e.target.value)}
                  >
                    <option value="">{ar.pos.selectProductPlaceholder}</option>
                    {filteredProducts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nameAr} —{' '}
                        {formatPiastresToEgp(p.sellingPricePiastres)}{' '}
                        {ar.currency} (
                        {p.soldBy === 'weight'
                          ? ar.units.unitType[p.unitType]
                          : ar.units.soldBy.unit}
                        )
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-secondary"
                    data-testid="pos-add-selected-btn"
                    disabled={!activeSelectedProductId}
                    onClick={handleAddSelectedProduct}
                  >
                    {ar.pos.addSelectedBtn}
                  </button>
                </div>
              </div>

              <div className="subsection">
                <h2>{ar.pos.cartTitle}</h2>
                {cart.length === 0 ? (
                  <p className="muted" data-testid="pos-cart-empty">
                    {ar.pos.emptyCart}
                  </p>
                ) : (
                  <div className="table-wrap">
                    <table data-testid="pos-cart-table">
                      <thead>
                        <tr>
                          <th>{ar.pos.colProduct}</th>
                          <th>{ar.pos.colUnitBadge}</th>
                          <th>{ar.pos.colQuantity}</th>
                          <th>{ar.pos.colUnitPrice}</th>
                          <th>{ar.pos.colLineDiscount}</th>
                          <th>{ar.pos.colLineTotal}</th>
                          <th>{ar.common.actions}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {cart.map((line, idx) => {
                          const gross = getLineGrossPiastres(line);
                          const parsedDiscount = discountAllowed
                            ? (parseOptionalEgpInput(line.discountInput) ?? 0)
                            : 0;
                          const netTotal = Math.max(0, gross - parsedDiscount);

                          return (
                            <tr key={line.id}>
                              <td>
                                <div>{line.nameAr}</div>
                                {line.kind === 'scale' && (
                                  <div className="muted small-text" dir="ltr">
                                    {line.scaleBarcode}
                                  </div>
                                )}
                                {line.kind !== 'scale' && line.barcode && (
                                  <div className="muted small-text" dir="ltr">
                                    {line.barcode}
                                  </div>
                                )}
                              </td>
                              <td>
                                {line.kind === 'unit' &&
                                  (line.packQuantity !== '1.000' ? (
                                    <span className="badge" dir="ltr">
                                      {ar.products.packBadgePrefix}{' '}
                                      {line.packQuantity}
                                    </span>
                                  ) : (
                                    <span className="badge">
                                      {ar.units.soldBy.unit}
                                    </span>
                                  ))}
                                {line.kind === 'weight' && (
                                  <span className="badge">
                                    {ar.units.soldBy.weight} (
                                    {ar.units.unitType[line.unitType]})
                                  </span>
                                )}
                                {line.kind === 'scale' && (
                                  <span className="badge">
                                    {ar.pos.scaleBadge} (
                                    {ar.scaleValueTypes[line.scaleValueType]})
                                  </span>
                                )}
                              </td>
                              <td>
                                {line.kind === 'unit' ? (
                                  <div className="pos-qty-controls">
                                    <button
                                      type="button"
                                      className="btn-secondary btn-sm"
                                      aria-label={ar.pos.decreaseQtyAria}
                                      data-testid={`pos-dec-qty-${idx}`}
                                      disabled={line.scanCount <= 1}
                                      onClick={() =>
                                        handleUpdateUnitQty(line.id, -1)
                                      }
                                    >
                                      -
                                    </button>
                                    <span
                                      className="pos-qty-value"
                                      dir="ltr"
                                      data-testid={`pos-line-qty-${idx}`}
                                    >
                                      {line.scanCount}
                                    </span>
                                    <button
                                      type="button"
                                      className="btn-secondary btn-sm"
                                      aria-label={ar.pos.increaseQtyAria}
                                      data-testid={`pos-inc-qty-${idx}`}
                                      onClick={() =>
                                        handleUpdateUnitQty(line.id, 1)
                                      }
                                    >
                                      +
                                    </button>
                                  </div>
                                ) : (
                                  <span
                                    dir="ltr"
                                    data-testid={`pos-line-qty-${idx}`}
                                  >
                                    {line.quantity}{' '}
                                    {ar.units.unitType[line.unitType]}
                                  </span>
                                )}
                              </td>
                              <td dir="ltr">
                                {formatPiastresToEgp(line.unitPricePiastres)}
                              </td>
                              <td>
                                <input
                                  type="text"
                                  dir="ltr"
                                  inputMode="decimal"
                                  className="pos-discount-input"
                                  aria-label={ar.pos.colLineDiscount}
                                  data-testid={`pos-line-discount-${idx}`}
                                  value={line.discountInput}
                                  disabled={!discountAllowed}
                                  onChange={(e) =>
                                    handleUpdateLineDiscount(
                                      line.id,
                                      e.target.value,
                                    )
                                  }
                                />
                              </td>
                              <td
                                dir="ltr"
                                data-testid={`pos-line-total-${idx}`}
                              >
                                {formatPiastresToEgp(netTotal)}
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="btn-danger btn-sm"
                                  data-testid={`pos-remove-line-${idx}`}
                                  onClick={() => handleRemoveLine(line.id)}
                                >
                                  {ar.pos.removeLineBtn}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>

            <aside className="card">
              <h2>{ar.pos.summaryTitle}</h2>

              <div className="form-stack">
                <label className="field">
                  <span>{ar.pos.cartDiscountLabel}</span>
                  <input
                    type="text"
                    dir="ltr"
                    inputMode="decimal"
                    data-testid="pos-cart-discount-input"
                    value={cartDiscountInput}
                    disabled={!discountAllowed}
                    onChange={(e) => handleCartDiscountChange(e.target.value)}
                  />
                </label>

                {!discountAllowed && (
                  <p
                    className="muted small-text"
                    data-testid="pos-discount-disabled-notice"
                  >
                    {ar.pos.discountDisabledNotice}
                  </p>
                )}

                {session.user.role === 'cashier' &&
                  maxCashierDiscountBps > 0 && (
                    <p className="muted small-text">
                      {ar.pos.cashierMaxDiscountPrefix}{' '}
                      <span dir="ltr">
                        {formatBpsToPercent(maxCashierDiscountBps)}
                      </span>
                    </p>
                  )}

                <label className="field">
                  <span>{ar.pos.paymentMethodLabel}</span>
                  <select
                    data-testid="pos-payment-method"
                    value={paymentMethod}
                    onChange={(e) =>
                      handlePaymentMethodChange(
                        e.target.value as PosPaymentMethodChoice,
                      )
                    }
                  >
                    <option value="cash">{ar.pos.paymentMethods.cash}</option>
                    <option value="card">{ar.pos.paymentMethods.card}</option>
                    <option value="mixed">{ar.pos.paymentMethods.mixed}</option>
                  </select>
                </label>

                {paymentMethod !== 'card' && (
                  <label className="field">
                    <span>{ar.pos.cashAmountLabel}</span>
                    <input
                      type="text"
                      dir="ltr"
                      inputMode="decimal"
                      data-testid="pos-cash-amount-input"
                      value={cashAmountEgp}
                      onChange={(e) => handleCashAmountChange(e.target.value)}
                    />
                  </label>
                )}

                {paymentMethod !== 'cash' && (
                  <>
                    <label className="field">
                      <span>{ar.pos.cardAmountLabel}</span>
                      <input
                        type="text"
                        dir="ltr"
                        inputMode="decimal"
                        data-testid="pos-card-amount-input"
                        value={cardAmountEgp}
                        onChange={(e) => handleCardAmountChange(e.target.value)}
                      />
                    </label>
                    <label className="field">
                      <span>{ar.pos.cardRefLabel}</span>
                      <input
                        type="text"
                        dir="ltr"
                        data-testid="pos-card-ref-input"
                        placeholder={ar.pos.cardRefPlaceholder}
                        value={cardRef}
                        onChange={(e) => handleCardRefChange(e.target.value)}
                      />
                    </label>
                  </>
                )}

                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="pos-exact-cash-btn"
                  disabled={cart.length === 0}
                  onClick={handleExactCash}
                >
                  {ar.pos.exactCashBtn}
                </button>
              </div>

              <div className="pos-summary-box">
                <div className="pos-total-row">
                  <span>{ar.pos.subtotalLabel}</span>
                  <span dir="ltr">
                    {formatPiastresToEgp(totals.subtotalPiastres)} {ar.currency}
                  </span>
                </div>
                {totals.totalDiscountsPiastres > 0 && (
                  <div className="pos-total-row">
                    <span>{ar.pos.receiptDiscountLabel}</span>
                    <span dir="ltr">
                      -{formatPiastresToEgp(totals.totalDiscountsPiastres)}{' '}
                      {ar.currency}
                    </span>
                  </div>
                )}
                <div className="pos-total-row pos-grand-total">
                  <span>{ar.pos.totalLabel}</span>
                  <span dir="ltr" data-testid="pos-total-display">
                    {formatPiastresToEgp(totals.totalPiastres)} {ar.currency}
                  </span>
                </div>
                <div className="pos-total-row">
                  <span>{ar.pos.paidLabel}</span>
                  <span dir="ltr">
                    {formatPiastresToEgp(totals.paidPiastres)} {ar.currency}
                  </span>
                </div>
                <div className="pos-total-row pos-change-row">
                  <span>{ar.pos.changeLabel}</span>
                  <span dir="ltr" data-testid="pos-change-display">
                    {formatPiastresToEgp(totals.changePiastres)} {ar.currency}
                  </span>
                </div>
                {totals.remainingPiastres > 0 && (
                  <div className="pos-total-row pos-remaining-row">
                    <span>{ar.pos.remainingLabel}</span>
                    <span dir="ltr" data-testid="pos-remaining-display">
                      {formatPiastresToEgp(totals.remainingPiastres)}{' '}
                      {ar.currency}
                    </span>
                  </div>
                )}
              </div>

              <div className="form-stack">
                <button
                  type="button"
                  className="btn-primary pos-pay-btn"
                  data-testid="pos-pay-btn"
                  disabled={submittingSale || cart.length === 0}
                  onClick={() => void handleCheckout()}
                >
                  {submittingSale ? ar.pos.payingBtn : ar.pos.payBtn}
                </button>
              </div>
            </aside>
          </div>

          <section className="card">
            <div className="section-header">
              <h2>{ar.pos.shiftSalesTitle}</h2>
              <button
                type="button"
                className="btn-secondary"
                data-testid="pos-load-shift-sales-btn"
                disabled={loadingShiftSales}
                onClick={() => void handleLoadShiftSales()}
              >
                {loadingShiftSales
                  ? ar.pos.loadingShiftSales
                  : ar.pos.loadShiftSalesBtn}
              </button>
            </div>

            {shiftSales !== null &&
              (shiftSales.length === 0 ? (
                <p className="muted">{ar.pos.emptyShiftSales}</p>
              ) : (
                <div className="table-wrap">
                  <table data-testid="pos-shift-sales-table">
                    <thead>
                      <tr>
                        <th>{ar.pos.invoiceNumberLabel}</th>
                        <th>{ar.pos.receiptPaymentMethodLabel}</th>
                        <th>{ar.pos.receiptTotalLabel}</th>
                        <th>{ar.common.actions}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shiftSales.map((s) => (
                        <tr key={s.id}>
                          <td dir="ltr">#{s.invoiceNumber}</td>
                          <td>{ar.pos.salePaymentMethods[s.paymentMethod]}</td>
                          <td dir="ltr">
                            {formatPiastresToEgp(s.totalPiastres)} {ar.currency}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              onClick={() => void handleInspectSale(s.id)}
                            >
                              {ar.pos.viewReceiptBtn}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
          </section>
        </div>
      )}

      {pendingWeightTarget !== null && (
        <div className="modal-backdrop">
          <div
            className="card modal-card pos-weight-modal"
            role="dialog"
            aria-modal="true"
            aria-label={ar.pos.weightModalTitle}
            data-testid="pos-weight-modal"
          >
            <h2>{ar.pos.weightModalTitle}</h2>
            <p>
              <strong>{pendingWeightTarget.product.nameAr}</strong> —{' '}
              {ar.pos.weightProductPricePrefix}{' '}
              <span dir="ltr">
                {formatPiastresToEgp(
                  pendingWeightTarget.product.sellingPricePiastres,
                )}
              </span>{' '}
              {ar.currency} /{' '}
              {ar.units.unitType[pendingWeightTarget.product.unitType]}
            </p>

            <form
              className="form-stack"
              onSubmit={(e) => handleConfirmManualWeight(e)}
            >
              <label className="field">
                <span>
                  {ar.pos.manualWeightLabel} (
                  {ar.units.unitType[pendingWeightTarget.product.unitType]})
                </span>
                <input
                  type="text"
                  dir="ltr"
                  inputMode="decimal"
                  data-testid="pos-manual-weight-input"
                  placeholder={ar.pos.manualWeightPlaceholder}
                  value={manualWeightInput}
                  onChange={(e) => {
                    setManualWeightInput(e.target.value);
                    setWeightModalError(null);
                  }}
                  autoFocus
                />
              </label>

              <div className="pos-modal-preview">
                <span>{ar.pos.weightPreviewLabel}</span>
                <span dir="ltr" data-testid="pos-weight-preview-total">
                  {weightPreviewTotalPiastres !== null
                    ? formatPiastresToEgp(weightPreviewTotalPiastres)
                    : '0.00'}{' '}
                  {ar.currency}
                </span>
              </div>

              {weightModalError && (
                <div role="alert" className="alert-error">
                  {weightModalError}
                </div>
              )}

              <div className="form-actions">
                <button
                  type="submit"
                  className="btn-primary"
                  data-testid="pos-weight-confirm"
                >
                  {ar.pos.weightConfirmBtn}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="pos-weight-cancel"
                  onClick={() => {
                    setPendingWeightTarget(null);
                    setManualWeightInput('');
                    setWeightModalError(null);
                  }}
                >
                  {ar.common.cancel}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </main>
  );
}
