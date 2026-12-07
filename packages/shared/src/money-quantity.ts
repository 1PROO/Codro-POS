import { z } from 'zod';

const STRICT_QUANTITY_RE = /^\d+(?:\.\d{1,3})?$/;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

/**
 * Returns true if `value` is a valid strict non-negative quantity string
 * accepted by `parseQuantityToMilli`.
 */
export function isValidQuantityString(value: string): boolean {
  return typeof value === 'string' && STRICT_QUANTITY_RE.test(value);
}

/**
 * Zod schema validating a strict non-negative decimal quantity string
 * with at most 3 fractional digits (compatible with `parseQuantityToMilli`).
 */
export const quantityStringSchema = z
  .string()
  .regex(
    STRICT_QUANTITY_RE,
    'Expected a non-negative decimal string with at most 3 decimal places',
  );

/**
 * Zod schema validating a strictly positive decimal quantity string (> 0)
 * with at most 3 fractional digits.
 */
export const positiveQuantityStringSchema = quantityStringSchema.refine(
  (value) => !isValidQuantityString(value) || parseQuantityToMilli(value) > 0n,
  {
    message: 'Quantity must be greater than zero',
  },
);

/**
 * Converts a `bigint` monetary/integer value into a JavaScript safe integer
 * at the JSON boundary, throwing `RangeError` if outside safe integer bounds.
 */
export function bigintToSafeInt(value: bigint): number {
  if (
    typeof value !== 'bigint' ||
    value > MAX_SAFE_BIGINT ||
    value < MIN_SAFE_BIGINT
  ) {
    throw new RangeError(
      `BigInt value ${String(value)} exceeds JavaScript safe integer bounds.`,
    );
  }
  return Number(value);
}

/**
 * Converts a JavaScript number into `bigint`, throwing `RangeError` if the
 * input is not a safe integer (`!Number.isSafeInteger(value)`).
 */
export function safeIntToBigInt(value: number): bigint {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new RangeError(
      `Number value ${String(value)} is not a safe integer.`,
    );
  }
  return BigInt(value);
}

/**
 * Parses a strict non-negative decimal string (max 3 fractional digits) into
 * integer milli-units (`bigint`). Rejects floats, scientific notation, signs,
 * whitespace, empty strings, and >3 decimal places.
 */
export function parseQuantityToMilli(str: string): bigint {
  if (typeof str !== 'string' || !STRICT_QUANTITY_RE.test(str)) {
    throw new RangeError(
      `Invalid quantity "${String(str)}": expected a non-negative decimal string with at most 3 decimal places.`,
    );
  }

  const dotIndex = str.indexOf('.');
  if (dotIndex === -1) {
    return BigInt(str) * 1000n;
  }

  const intPart = str.slice(0, dotIndex);
  const fracPart = str.slice(dotIndex + 1).padEnd(3, '0');
  return BigInt(intPart) * 1000n + BigInt(fracPart);
}

/**
 * Formats integer milli-units (`bigint`) into an exact 3-decimal string
 * (e.g. `335n` -> `"0.335"`, `1000n` -> `"1.000"`, `-335n` -> `"-0.335"`).
 */
export function formatMilli(milli: bigint): string {
  const sign = milli < 0n ? '-' : '';
  const abs = milli < 0n ? -milli : milli;
  const whole = abs / 1000n;
  const frac = (abs % 1000n).toString().padStart(3, '0');
  return `${sign}${whole.toString()}.${frac}`;
}

/**
 * Computes line total (or line cost) in whole integer piastres using
 * half-up rounding: `floor((quantityMilli * unitPricePiastres + 500n) / 1000n)`.
 */
export function calculateLineTotalPiastres(
  quantityMilli: bigint,
  unitPricePiastres: bigint,
): bigint {
  if (quantityMilli < 0n) {
    throw new RangeError('quantityMilli must be non-negative.');
  }
  if (unitPricePiastres < 0n) {
    throw new RangeError('unitPricePiastres must be non-negative.');
  }
  return (quantityMilli * unitPricePiastres + 500n) / 1000n;
}

/**
 * Computes the updated weighted-average unit cost in whole integer piastres
 * using exact `bigint` half-up rounding (zero floats).
 *
 * When `oldQtyMilli <= 0n`, prior on-hand stock is zero or negative, so the
 * received unit cost becomes the new cost (`recvCostPiastres`).
 */
export function calculateWeightedAverageCostPiastres(
  oldQtyMilli: bigint,
  oldCostPiastres: bigint,
  recvQtyMilli: bigint,
  recvCostPiastres: bigint,
): bigint {
  if (oldCostPiastres < 0n) {
    throw new RangeError('oldCostPiastres must be non-negative.');
  }
  if (recvQtyMilli <= 0n) {
    throw new RangeError('recvQtyMilli must be positive.');
  }
  if (recvCostPiastres < 0n) {
    throw new RangeError('recvCostPiastres must be non-negative.');
  }

  if (oldQtyMilli <= 0n) {
    return recvCostPiastres;
  }

  const numerator =
    oldQtyMilli * oldCostPiastres + recvQtyMilli * recvCostPiastres;
  const denominator = oldQtyMilli + recvQtyMilli;
  return (numerator * 2n + denominator) / (2n * denominator);
}

/**
 * Derives exact integer milli-units from a total price label and per-unit price
 * using half-up rounding, clamped to at least `1n` so positive-price labels
 * always yield a strictly positive DB quantity (`> 0`).
 */
export function deriveQuantityMilliFromPricePiastres(
  totalPricePiastres: bigint,
  unitPricePiastres: bigint,
): bigint {
  if (typeof totalPricePiastres !== 'bigint' || totalPricePiastres <= 0n) {
    throw new RangeError('totalPricePiastres must be positive.');
  }
  if (typeof unitPricePiastres !== 'bigint' || unitPricePiastres <= 0n) {
    throw new RangeError('unitPricePiastres must be positive.');
  }

  const raw =
    (totalPricePiastres * 1000n * 2n + unitPricePiastres) /
    (2n * unitPricePiastres);
  return raw > 0n ? raw : 1n;
}
