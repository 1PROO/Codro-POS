import type { ScaleValueType } from './domain.ts';
import { formatMilli } from './money-quantity.ts';

const DIGITS_ONLY_RE = /^\d+$/;
const TWELVE_DIGITS_RE = /^\d{12}$/;
const THIRTEEN_DIGITS_RE = /^\d{13}$/;
const SAMPLE_BARCODE_RE = /^\d{8,18}$/;
const KNOWN_VALUE_RE = /^\d+(?:\.\d{1,4})?$/;

export interface ScaleBarcodeConfigLike {
  id?: string;
  name: string;
  prefix: string;
  barcodeLength: number;
  productCodeLength: number;
  valueType: ScaleValueType;
  valueLength: number;
  valueDecimals: number;
  hasCheckDigit: boolean;
  isActive: boolean;
}

export interface ParsedScaleBarcodeBase {
  barcode: string;
  configId?: string;
  configName: string;
  prefix: string;
  productCode: string;
  rawValue: bigint;
  valueDecimals: number;
  valueType: ScaleValueType;
}

export interface ParsedScaleWeightBarcode extends ParsedScaleBarcodeBase {
  valueType: 'weight';
  quantityMilli: bigint;
  quantity: string;
}

export interface ParsedScalePriceBarcode extends ParsedScaleBarcodeBase {
  valueType: 'price';
  pricePiastres: bigint;
}

export type ParsedScaleBarcode =
  ParsedScaleWeightBarcode | ParsedScalePriceBarcode;

export const SCALE_BARCODE_PRESETS: readonly ScaleBarcodeConfigLike[] = [
  {
    name: 'EAN-13 Weight (20 + 5 code + 5 weight, 3 decimals)',
    prefix: '20',
    barcodeLength: 13,
    productCodeLength: 5,
    valueType: 'weight',
    valueLength: 5,
    valueDecimals: 3,
    hasCheckDigit: true,
    isActive: true,
  },
  {
    name: 'EAN-13 Price (21 + 5 code + 5 price, 2 decimals)',
    prefix: '21',
    barcodeLength: 13,
    productCodeLength: 5,
    valueType: 'price',
    valueLength: 5,
    valueDecimals: 2,
    hasCheckDigit: true,
    isActive: true,
  },
  {
    name: 'EAN-13 Weight (22 + 4 code + 6 weight, 3 decimals)',
    prefix: '22',
    barcodeLength: 13,
    productCodeLength: 4,
    valueType: 'weight',
    valueLength: 6,
    valueDecimals: 3,
    hasCheckDigit: true,
    isActive: true,
  },
  {
    name: 'EAN-13 Price (27 + 6 code + 4 price, 2 decimals)',
    prefix: '27',
    barcodeLength: 13,
    productCodeLength: 6,
    valueType: 'price',
    valueLength: 4,
    valueDecimals: 2,
    hasCheckDigit: true,
    isActive: true,
  },
] as const;

/**
 * Computes the EAN-13 modulo-10 check digit for a 12-digit payload string.
 */
export function computeEan13CheckDigit(first12: string): string {
  if (typeof first12 !== 'string' || !TWELVE_DIGITS_RE.test(first12)) {
    throw new RangeError(
      `Invalid EAN-13 payload "${String(first12)}": expected exactly 12 digits.`,
    );
  }

  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const digit = first12.charCodeAt(i) - 48;
    sum += i % 2 === 0 ? digit : digit * 3;
  }

  const check = (10 - (sum % 10)) % 10;
  return String(check);
}

/**
 * Validates a 13-digit EAN-13 barcode against its trailing check digit.
 */
export function validateEan13CheckDigit(barcode: string): boolean {
  if (typeof barcode !== 'string' || !THIRTEEN_DIGITS_RE.test(barcode)) {
    return false;
  }
  return computeEan13CheckDigit(barcode.slice(0, 12)) === barcode[12];
}

function isValidConfigGeometry(config: ScaleBarcodeConfigLike): boolean {
  if (
    !config.isActive ||
    !DIGITS_ONLY_RE.test(config.prefix) ||
    config.prefix.length === 0 ||
    !Number.isInteger(config.barcodeLength) ||
    config.barcodeLength < 8 ||
    !Number.isInteger(config.productCodeLength) ||
    config.productCodeLength <= 0 ||
    !Number.isInteger(config.valueLength) ||
    config.valueLength <= 0 ||
    !Number.isInteger(config.valueDecimals) ||
    config.valueDecimals < 0 ||
    config.valueDecimals > 4
  ) {
    return false;
  }

  const expectedLength =
    config.prefix.length +
    config.productCodeLength +
    config.valueLength +
    (config.hasCheckDigit ? 1 : 0);

  return expectedLength === config.barcodeLength;
}

function convertWeightToMilli(rawValue: bigint, valueDecimals: number): bigint {
  if (valueDecimals <= 3) {
    return rawValue * 10n ** BigInt(3 - valueDecimals);
  }
  return (rawValue + 5n) / 10n;
}

function convertPriceToPiastres(
  rawValue: bigint,
  valueDecimals: number,
): bigint {
  if (valueDecimals <= 2) {
    return rawValue * 10n ** BigInt(2 - valueDecimals);
  }
  const divisor = 10n ** BigInt(valueDecimals - 2);
  return (rawValue + divisor / 2n) / divisor;
}

/**
 * Pure scale barcode parser using integer/BigInt arithmetic only.
 * Matches active configs by exact length and longest prefix first.
 */
export function parseScaleBarcode(
  barcode: string,
  configs: readonly ScaleBarcodeConfigLike[],
): ParsedScaleBarcode | null {
  if (typeof barcode !== 'string' || !DIGITS_ONLY_RE.test(barcode)) {
    return null;
  }

  const matches = configs
    .filter(
      (config) =>
        isValidConfigGeometry(config) &&
        barcode.length === config.barcodeLength &&
        barcode.startsWith(config.prefix),
    )
    .sort((a, b) => b.prefix.length - a.prefix.length);

  const config = matches[0];
  if (!config) {
    return null;
  }

  if (
    config.hasCheckDigit &&
    config.barcodeLength === 13 &&
    !validateEan13CheckDigit(barcode)
  ) {
    return null;
  }

  const codeStart = config.prefix.length;
  const codeEnd = codeStart + config.productCodeLength;
  const productCode = barcode.slice(codeStart, codeEnd);
  const rawValueStr = barcode.slice(codeEnd, codeEnd + config.valueLength);
  const rawValue = BigInt(rawValueStr);

  const base: ParsedScaleBarcodeBase = {
    barcode,
    ...(config.id !== undefined ? { configId: config.id } : {}),
    configName: config.name,
    prefix: config.prefix,
    productCode,
    rawValue,
    valueDecimals: config.valueDecimals,
    valueType: config.valueType,
  };

  if (config.valueType === 'weight') {
    const quantityMilli = convertWeightToMilli(rawValue, config.valueDecimals);
    return {
      ...base,
      valueType: 'weight',
      quantityMilli,
      quantity: formatMilli(quantityMilli),
    };
  }

  const pricePiastres = convertPriceToPiastres(rawValue, config.valueDecimals);
  return {
    ...base,
    valueType: 'price',
    pricePiastres,
  };
}

export interface InferScaleConfigInput {
  sampleBarcode: string;
  knownProductCode: string;
  valueType: ScaleValueType;
  knownValueStr: string;
  name?: string;
}

export interface InferredScaleConfig {
  name: string;
  prefix: string;
  barcodeLength: number;
  productCodeLength: number;
  valueType: ScaleValueType;
  valueLength: number;
  valueDecimals: number;
  hasCheckDigit: boolean;
  isActive: boolean;
}

export type InferScaleConfigResult =
  | {
      ok: true;
      config: InferredScaleConfig;
      preview: ParsedScaleBarcode;
    }
  | {
      ok: false;
      error: string;
    };

function parseDecimalToE4(str: string): bigint {
  const dotIndex = str.indexOf('.');
  if (dotIndex === -1) {
    return BigInt(str) * 10000n;
  }
  const intPart = str.slice(0, dotIndex);
  const fracPart = str.slice(dotIndex + 1).padEnd(4, '0');
  return BigInt(intPart) * 10000n + BigInt(fracPart);
}

function getDecimalPreferences(
  valueType: ScaleValueType,
  knownValueStr: string,
): number[] {
  const dotIndex = knownValueStr.indexOf('.');
  const explicitDecimals =
    dotIndex === -1 ? null : knownValueStr.length - dotIndex - 1;
  const typeDefault = valueType === 'weight' ? 3 : 2;
  const candidates = [
    ...(explicitDecimals !== null ? [explicitDecimals] : []),
    typeDefault,
    2,
    3,
    1,
    0,
    4,
  ];
  return Array.from(new Set(candidates));
}

function findMatchingDecimals(
  rawValue: bigint,
  knownValueE4: bigint,
  preferenceOrder: readonly number[],
): number | null {
  if (knownValueE4 === 0n) {
    if (rawValue !== 0n) {
      return null;
    }
    return preferenceOrder[0] ?? 2;
  }

  for (const decimals of preferenceOrder) {
    const scaled = rawValue * 10n ** BigInt(4 - decimals);
    if (scaled === knownValueE4) {
      return decimals;
    }
  }
  return null;
}

/**
 * Infers a `scale_barcode_configs` layout from a scanned sample label,
 * known SKU/product code, value type, and known label weight or price.
 */
export function inferScaleBarcodeConfigFromSample(
  input: InferScaleConfigInput,
): InferScaleConfigResult {
  const sampleBarcode = input.sampleBarcode.trim();
  const knownProductCode = input.knownProductCode.trim();
  const knownValueStr = input.knownValueStr.trim();

  if (!SAMPLE_BARCODE_RE.test(sampleBarcode)) {
    return {
      ok: false,
      error: 'Sample barcode must be 8 to 18 digits',
    };
  }

  if (!DIGITS_ONLY_RE.test(knownProductCode) || knownProductCode.length === 0) {
    return {
      ok: false,
      error: 'Known product code must contain digits only',
    };
  }

  if (!KNOWN_VALUE_RE.test(knownValueStr)) {
    return {
      ok: false,
      error:
        'Known value must be a non-negative decimal with at most 4 decimal places',
    };
  }

  const knownValueE4 = parseDecimalToE4(knownValueStr);
  const decimalPreferences = getDecimalPreferences(
    input.valueType,
    knownValueStr,
  );
  const checkDigitCandidates =
    sampleBarcode.length === 13 && validateEan13CheckDigit(sampleBarcode)
      ? [true, false]
      : [false];

  for (const hasCheckDigit of checkDigitCandidates) {
    const valueEnd = sampleBarcode.length - (hasCheckDigit ? 1 : 0);
    let searchFrom = 1;

    while (searchFrom < valueEnd) {
      const idx = sampleBarcode.indexOf(knownProductCode, searchFrom);
      if (idx === -1 || idx >= valueEnd) {
        break;
      }

      const valueStart = idx + knownProductCode.length;
      const valueLength = valueEnd - valueStart;

      if (valueLength > 0) {
        const prefix = sampleBarcode.slice(0, idx);
        const valueDigits = sampleBarcode.slice(valueStart, valueEnd);
        const rawValue = BigInt(valueDigits);
        const valueDecimals = findMatchingDecimals(
          rawValue,
          knownValueE4,
          decimalPreferences,
        );

        if (valueDecimals !== null) {
          const config: InferredScaleConfig = {
            name: input.name?.trim() || `Scale ${prefix}`,
            prefix,
            barcodeLength: sampleBarcode.length,
            productCodeLength: knownProductCode.length,
            valueType: input.valueType,
            valueLength,
            valueDecimals,
            hasCheckDigit,
            isActive: true,
          };

          const preview = parseScaleBarcode(sampleBarcode, [config]);
          if (preview) {
            return { ok: true, config, preview };
          }
        }
      }

      searchFrom = idx + 1;
    }
  }

  return {
    ok: false,
    error:
      'Could not infer scale barcode layout from the provided sample, product code, and value',
  };
}
