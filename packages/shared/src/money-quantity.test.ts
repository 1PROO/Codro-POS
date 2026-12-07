import { describe, expect, it } from 'vitest';
import {
  bigintToSafeInt,
  calculateLineTotalPiastres,
  calculateWeightedAverageCostPiastres,
  deriveQuantityMilliFromPricePiastres,
  formatMilli,
  parseQuantityToMilli,
  positiveQuantityStringSchema,
  quantityStringSchema,
  safeIntToBigInt,
} from './money-quantity.ts';

describe('parseQuantityToMilli', () => {
  it('parses valid decimal strings up to 3 decimal places into bigint milli-units', () => {
    expect(parseQuantityToMilli('0')).toBe(0n);
    expect(parseQuantityToMilli('0.000')).toBe(0n);
    expect(parseQuantityToMilli('0.001')).toBe(1n);
    expect(parseQuantityToMilli('0.335')).toBe(335n);
    expect(parseQuantityToMilli('1')).toBe(1000n);
    expect(parseQuantityToMilli('1.5')).toBe(1500n);
    expect(parseQuantityToMilli('12.34')).toBe(12340n);
    expect(parseQuantityToMilli('999999999.999')).toBe(999999999999n);
    expect(parseQuantityToMilli('123456789012345.678')).toBe(
      123456789012345678n,
    );
  });

  it.each([
    '',
    ' ',
    ' 1',
    '1 ',
    '-0.1',
    '-1',
    '+1',
    '1e3',
    '1E3',
    '1E-2',
    'NaN',
    'Infinity',
    '-Infinity',
    '1.2345',
    '0.0001',
    '1.',
    '.5',
    '1,234',
    '1_000',
    'abc',
  ])('rejects invalid input %j', (bad) => {
    expect(() => parseQuantityToMilli(bad)).toThrow(RangeError);
  });
});

describe('formatMilli', () => {
  it('formats zero, positive, negative, and huge bigint milli-units', () => {
    expect(formatMilli(0n)).toBe('0.000');
    expect(formatMilli(1n)).toBe('0.001');
    expect(formatMilli(335n)).toBe('0.335');
    expect(formatMilli(1000n)).toBe('1.000');
    expect(formatMilli(12500n)).toBe('12.500');
    expect(formatMilli(-1n)).toBe('-0.001');
    expect(formatMilli(-335n)).toBe('-0.335');
    expect(formatMilli(-1000n)).toBe('-1.000');
    expect(formatMilli(123456789012345678n)).toBe('123456789012345.678');
  });

  it('round-trips valid quantities', () => {
    expect(formatMilli(parseQuantityToMilli('1'))).toBe('1.000');
    expect(formatMilli(parseQuantityToMilli('0.4'))).toBe('0.400');
    expect(formatMilli(parseQuantityToMilli('0.335'))).toBe('0.335');
  });
});

describe('calculateLineTotalPiastres', () => {
  it('computes documented examples and huge bigint values without floats', () => {
    expect(calculateLineTotalPiastres(335n, 12500n)).toBe(4188n);
    expect(calculateLineTotalPiastres(1n, 1n)).toBe(0n);
    expect(calculateLineTotalPiastres(1000n, 999n)).toBe(999n);
    expect(calculateLineTotalPiastres(0n, 12500n)).toBe(0n);
    expect(calculateLineTotalPiastres(999_999_999_999n, 10_000_000_000n)).toBe(
      9_999_999_999_990_000_000n,
    );
  });

  it.each([
    { qtyMilli: 499n, price: 1n, expected: 0n },
    { qtyMilli: 500n, price: 1n, expected: 1n },
    { qtyMilli: 500n, price: 2n, expected: 1n },
    { qtyMilli: 500n, price: 3n, expected: 2n },
    { qtyMilli: 500n, price: 4n, expected: 2n },
    { qtyMilli: 500n, price: 5n, expected: 3n },
    { qtyMilli: 250n, price: 2n, expected: 1n },
    { qtyMilli: 125n, price: 4n, expected: 1n },
    { qtyMilli: 1n, price: 500n, expected: 1n },
    { qtyMilli: 1n, price: 499n, expected: 0n },
    { qtyMilli: 333n, price: 3n, expected: 1n },
    { qtyMilli: 333n, price: 1500n, expected: 500n },
  ])(
    'applies half-up rounding for $qtyMilli * $price -> $expected',
    ({ qtyMilli, price, expected }) => {
      expect(calculateLineTotalPiastres(qtyMilli, price)).toBe(expected);
    },
  );

  it('rejects negative quantityMilli or unitPricePiastres', () => {
    expect(() => calculateLineTotalPiastres(-1n, 100n)).toThrow(RangeError);
    expect(() => calculateLineTotalPiastres(1000n, -1n)).toThrow(RangeError);
  });
});

describe('bigintToSafeInt', () => {
  it('converts safe bigint values including zero and exact safe integer bounds', () => {
    expect(bigintToSafeInt(0n)).toBe(0);
    expect(bigintToSafeInt(12500n)).toBe(12500);
    expect(bigintToSafeInt(-12500n)).toBe(-12500);
    expect(bigintToSafeInt(BigInt(Number.MAX_SAFE_INTEGER))).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(bigintToSafeInt(BigInt(Number.MIN_SAFE_INTEGER))).toBe(
      Number.MIN_SAFE_INTEGER,
    );
  });

  it('throws RangeError when exceeding MAX_SAFE_INTEGER or MIN_SAFE_INTEGER', () => {
    expect(() => bigintToSafeInt(BigInt(Number.MAX_SAFE_INTEGER) + 1n)).toThrow(
      RangeError,
    );
    expect(() => bigintToSafeInt(BigInt(Number.MIN_SAFE_INTEGER) - 1n)).toThrow(
      RangeError,
    );
    expect(() => bigintToSafeInt(999_999_999_999_999_999n)).toThrow(RangeError);
  });
});

describe('safeIntToBigInt', () => {
  it('converts safe integers including zero and exact safe bounds', () => {
    expect(safeIntToBigInt(0)).toBe(0n);
    expect(safeIntToBigInt(42)).toBe(42n);
    expect(safeIntToBigInt(-42)).toBe(-42n);
    expect(safeIntToBigInt(Number.MAX_SAFE_INTEGER)).toBe(
      BigInt(Number.MAX_SAFE_INTEGER),
    );
    expect(safeIntToBigInt(Number.MIN_SAFE_INTEGER)).toBe(
      BigInt(Number.MIN_SAFE_INTEGER),
    );
  });

  it.each([
    1.5,
    0.1,
    -0.01,
    Number.MAX_SAFE_INTEGER + 1,
    Number.MIN_SAFE_INTEGER - 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ])('throws RangeError for non-safe-integer %j', (bad) => {
    expect(() => safeIntToBigInt(bad)).toThrow(RangeError);
  });
});

describe('quantityStringSchema and positiveQuantityStringSchema', () => {
  it('accepts valid non-negative quantity strings up to 3 decimals', () => {
    expect(quantityStringSchema.safeParse('0').success).toBe(true);
    expect(quantityStringSchema.safeParse('0.000').success).toBe(true);
    expect(quantityStringSchema.safeParse('12.345').success).toBe(true);
    expect(positiveQuantityStringSchema.safeParse('0.001').success).toBe(true);
    expect(positiveQuantityStringSchema.safeParse('1').success).toBe(true);
  });

  it('rejects invalid decimal strings, >3 decimals, and zero for positive schema', () => {
    expect(quantityStringSchema.safeParse('-1').success).toBe(false);
    expect(quantityStringSchema.safeParse('1.2345').success).toBe(false);
    expect(quantityStringSchema.safeParse('1e2').success).toBe(false);
    expect(quantityStringSchema.safeParse('').success).toBe(false);
    expect(positiveQuantityStringSchema.safeParse('0').success).toBe(false);
    expect(positiveQuantityStringSchema.safeParse('0.000').success).toBe(false);
  });
});

describe('calculateWeightedAverageCostPiastres', () => {
  it('sets cost to recvCostPiastres when oldQtyMilli is zero or negative', () => {
    expect(calculateWeightedAverageCostPiastres(0n, 2800n, 5000n, 3100n)).toBe(
      3100n,
    );
    expect(calculateWeightedAverageCostPiastres(0n, 0n, 1000n, 0n)).toBe(0n);
    expect(calculateWeightedAverageCostPiastres(-1n, 2800n, 5000n, 3100n)).toBe(
      3100n,
    );
    expect(
      calculateWeightedAverageCostPiastres(-5000n, 4000n, 3000n, 4600n),
    ).toBe(4600n);
  });

  it('rounds exact .5 ties half-up and respects <0.5 down and >0.5 up', () => {
    // Exact .5 ties -> round up
    expect(calculateWeightedAverageCostPiastres(1000n, 100n, 1000n, 101n)).toBe(
      101n,
    );
    expect(calculateWeightedAverageCostPiastres(1000n, 101n, 1000n, 100n)).toBe(
      101n,
    );
    expect(calculateWeightedAverageCostPiastres(1000n, 0n, 1000n, 1n)).toBe(1n);
    expect(calculateWeightedAverageCostPiastres(3000n, 100n, 1000n, 102n)).toBe(
      101n,
    );

    // Strictly < 0.5 -> round down
    expect(calculateWeightedAverageCostPiastres(5000n, 100n, 1000n, 102n)).toBe(
      100n,
    );
    expect(calculateWeightedAverageCostPiastres(1001n, 100n, 1000n, 101n)).toBe(
      100n,
    );

    // Strictly > 0.5 -> round up
    expect(calculateWeightedAverageCostPiastres(1000n, 100n, 1001n, 101n)).toBe(
      101n,
    );
    expect(
      calculateWeightedAverageCostPiastres(5000n, 2800n, 15500n, 2900n),
    ).toBe(2876n);
  });

  it('handles fractional kg quantities, zero costs, and huge bigints without floats', () => {
    // 335*24000 + 1250*26000 = 40540000 / 1585 = 25577 + 455/1585 (< 0.5)
    expect(
      calculateWeightedAverageCostPiastres(335n, 24000n, 1250n, 26000n),
    ).toBe(25577n);
    // 335*12500 + 1250*14000 = 21687500 / 1585 = 13682 + 1530/1585 (> 0.5)
    expect(
      calculateWeightedAverageCostPiastres(335n, 12500n, 1250n, 14000n),
    ).toBe(13683n);
    expect(calculateWeightedAverageCostPiastres(1000n, 0n, 1000n, 0n)).toBe(0n);

    // Beyond Number.MAX_SAFE_INTEGER precision: float64 would corrupt low bits
    expect(
      calculateWeightedAverageCostPiastres(
        999_999_999_999n,
        10_000_000_000n,
        999_999_999_999n,
        10_000_000_001n,
      ),
    ).toBe(10_000_000_001n);
    expect(
      calculateWeightedAverageCostPiastres(
        999_999_999_999n,
        9_007_199_254_740_993n,
        999_999_999_999n,
        9_007_199_254_740_995n,
      ),
    ).toBe(9_007_199_254_740_994n);
  });

  it('throws RangeError for non-positive recvQtyMilli or negative costs', () => {
    expect(() =>
      calculateWeightedAverageCostPiastres(1000n, 100n, 0n, 100n),
    ).toThrow(RangeError);
    expect(() =>
      calculateWeightedAverageCostPiastres(1000n, 100n, -1n, 100n),
    ).toThrow(RangeError);
    expect(() =>
      calculateWeightedAverageCostPiastres(1000n, -1n, 1000n, 100n),
    ).toThrow(RangeError);
    expect(() =>
      calculateWeightedAverageCostPiastres(1000n, 100n, 1000n, -1n),
    ).toThrow(RangeError);
    expect(() =>
      calculateWeightedAverageCostPiastres(0n, -1n, 1000n, 100n),
    ).toThrow(RangeError);
  });
});

describe('deriveQuantityMilliFromPricePiastres', () => {
  it('computes exact divisions and huge bigints without floats', () => {
    expect(deriveQuantityMilliFromPricePiastres(16000n, 32000n)).toBe(500n);
    expect(deriveQuantityMilliFromPricePiastres(32000n, 32000n)).toBe(1000n);
    expect(deriveQuantityMilliFromPricePiastres(48000n, 32000n)).toBe(1500n);
    expect(deriveQuantityMilliFromPricePiastres(4188n, 12500n)).toBe(335n);

    // Beyond MAX_SAFE_INTEGER precision
    expect(
      deriveQuantityMilliFromPricePiastres(
        9_007_199_254_740_993n,
        9_007_199_254_740_993n,
      ),
    ).toBe(1000n);
    expect(
      deriveQuantityMilliFromPricePiastres(
        18_014_398_509_481_986n,
        9_007_199_254_740_993n,
      ),
    ).toBe(2000n);
  });

  it.each([
    // Exact .5 milli ties -> round up
    { total: 1n, unit: 2000n, expected: 1n },
    { total: 3n, unit: 2000n, expected: 2n },
    { total: 5n, unit: 2000n, expected: 3n },
    { total: 1n, unit: 2n, expected: 500n },
    { total: 3n, unit: 400n, expected: 8n }, // 7.5 -> 8
    // Strictly < .5 milli -> round down (unless clamped to 1n)
    { total: 10000n, unit: 30000n, expected: 333n }, // 333.333... -> 333
    { total: 3n, unit: 2001n, expected: 1n }, // 1.499... -> 1
    // Strictly > .5 milli -> round up
    { total: 20000n, unit: 30000n, expected: 667n }, // 666.666... -> 667
    { total: 3n, unit: 1999n, expected: 2n }, // 1.5007... -> 2
  ])(
    'applies half-up rounding for total=$total / unit=$unit -> $expected',
    ({ total, unit, expected }) => {
      expect(deriveQuantityMilliFromPricePiastres(total, unit)).toBe(expected);
    },
  );

  it('clamps tiny positive ratios below 0.5 milli to 1n', () => {
    expect(deriveQuantityMilliFromPricePiastres(1n, 2001n)).toBe(1n);
    expect(deriveQuantityMilliFromPricePiastres(1n, 1_000_000n)).toBe(1n);
    expect(deriveQuantityMilliFromPricePiastres(10n, 100_000n)).toBe(1n);
  });

  it('throws RangeError for zero or negative inputs', () => {
    expect(() => deriveQuantityMilliFromPricePiastres(0n, 100n)).toThrow(
      RangeError,
    );
    expect(() => deriveQuantityMilliFromPricePiastres(-1n, 100n)).toThrow(
      RangeError,
    );
    expect(() => deriveQuantityMilliFromPricePiastres(100n, 0n)).toThrow(
      RangeError,
    );
    expect(() => deriveQuantityMilliFromPricePiastres(100n, -1n)).toThrow(
      RangeError,
    );
    expect(() => deriveQuantityMilliFromPricePiastres(0n, 0n)).toThrow(
      RangeError,
    );
  });
});
