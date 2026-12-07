const STRICT_QUANTITY_RE = /^\d+(?:\.\d{1,3})?$/;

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
