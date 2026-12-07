import { describe, expect, it } from 'vitest';
import {
  bigintToSafeInt,
  calculateLineTotalPiastres,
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
