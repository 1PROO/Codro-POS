import { describe, expect, it } from 'vitest';
import {
  computeEan13CheckDigit,
  inferScaleBarcodeConfigFromSample,
  parseScaleBarcode,
  SCALE_BARCODE_PRESETS,
  validateEan13CheckDigit,
  type ScaleBarcodeConfigLike,
} from './scale-barcode.ts';

function makeEan13(first12: string): string {
  return `${first12}${computeEan13CheckDigit(first12)}`;
}

describe('computeEan13CheckDigit & validateEan13CheckDigit', () => {
  it('computes and validates standard EAN-13 check digits', () => {
    expect(computeEan13CheckDigit('400638133393')).toBe('1');
    expect(validateEan13CheckDigit('4006381333931')).toBe(true);
    expect(validateEan13CheckDigit('4006381333932')).toBe(false);

    const sample = makeEan13('201234500350');
    expect(sample).toHaveLength(13);
    expect(validateEan13CheckDigit(sample)).toBe(true);
  });

  it('rejects malformed payloads', () => {
    expect(() => computeEan13CheckDigit('12345')).toThrow(RangeError);
    expect(() => computeEan13CheckDigit('1234567890123')).toThrow(RangeError);
    expect(() => computeEan13CheckDigit('20123450035a')).toThrow(RangeError);

    expect(validateEan13CheckDigit('')).toBe(false);
    expect(validateEan13CheckDigit('123456789012')).toBe(false);
    expect(validateEan13CheckDigit('201234500350a')).toBe(false);
  });
});

describe('parseScaleBarcode', () => {
  it('parses all 4 SCALE_BARCODE_PRESETS accurately', () => {
    // Preset 20: weight, 5 code + 5 weight, 3 decimals
    const b20 = makeEan13('201004200350');
    const p20 = parseScaleBarcode(b20, SCALE_BARCODE_PRESETS);
    expect(p20).toEqual({
      barcode: b20,
      configName: SCALE_BARCODE_PRESETS[0]!.name,
      prefix: '20',
      productCode: '10042',
      rawValue: 350n,
      valueDecimals: 3,
      valueType: 'weight',
      quantityMilli: 350n,
      quantity: '0.350',
    });

    // Preset 21: price, 5 code + 5 price, 2 decimals
    const b21 = makeEan13('210078912450');
    const p21 = parseScaleBarcode(b21, SCALE_BARCODE_PRESETS);
    expect(p21).toEqual({
      barcode: b21,
      configName: SCALE_BARCODE_PRESETS[1]!.name,
      prefix: '21',
      productCode: '00789',
      rawValue: 12450n,
      valueDecimals: 2,
      valueType: 'price',
      pricePiastres: 12450n,
    });

    // Preset 22: weight, 4 code + 6 weight, 3 decimals
    const b22 = makeEan13('224321001250');
    const p22 = parseScaleBarcode(b22, SCALE_BARCODE_PRESETS);
    expect(p22).toEqual({
      barcode: b22,
      configName: SCALE_BARCODE_PRESETS[2]!.name,
      prefix: '22',
      productCode: '4321',
      rawValue: 1250n,
      valueDecimals: 3,
      valueType: 'weight',
      quantityMilli: 1250n,
      quantity: '1.250',
    });

    // Preset 27: price, 6 code + 4 price, 2 decimals
    const b27 = makeEan13('276543214995');
    const p27 = parseScaleBarcode(b27, SCALE_BARCODE_PRESETS);
    expect(p27).toEqual({
      barcode: b27,
      configName: SCALE_BARCODE_PRESETS[3]!.name,
      prefix: '27',
      productCode: '654321',
      rawValue: 4995n,
      valueDecimals: 2,
      valueType: 'price',
      pricePiastres: 4995n,
    });
  });

  it('returns null on invalid EAN-13 check digit when hasCheckDigit is true', () => {
    const valid = makeEan13('201004200350');
    const lastDigit = Number(valid[12]);
    const corrupted = `${valid.slice(0, 12)}${(lastDigit + 1) % 10}`;
    expect(parseScaleBarcode(corrupted, SCALE_BARCODE_PRESETS)).toBeNull();
  });

  it('returns null for non-digit barcodes or unmatched prefixes/lengths', () => {
    expect(
      parseScaleBarcode('201004200350a', SCALE_BARCODE_PRESETS),
    ).toBeNull();
    expect(
      parseScaleBarcode('6221000000015', SCALE_BARCODE_PRESETS),
    ).toBeNull();
    expect(parseScaleBarcode('20100420035', SCALE_BARCODE_PRESETS)).toBeNull();
  });

  it('ignores inactive configs and prefers longest matching prefix', () => {
    const configs: ScaleBarcodeConfigLike[] = [
      {
        id: 'cfg-short',
        name: 'Short 20',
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
        id: 'cfg-long-inactive',
        name: 'Inactive 201',
        prefix: '201',
        barcodeLength: 13,
        productCodeLength: 4,
        valueType: 'price',
        valueLength: 5,
        valueDecimals: 2,
        hasCheckDigit: true,
        isActive: false,
      },
      {
        id: 'cfg-long-active',
        name: 'Active 209',
        prefix: '209',
        barcodeLength: 13,
        productCodeLength: 4,
        valueType: 'price',
        valueLength: 5,
        valueDecimals: 2,
        hasCheckDigit: true,
        isActive: true,
      },
    ];

    const barcode201 = makeEan13('201123400500');
    const res201 = parseScaleBarcode(barcode201, configs);
    expect(res201?.configId).toBe('cfg-short');
    expect(res201?.valueType).toBe('weight');

    const barcode209 = makeEan13('209123400500');
    const res209 = parseScaleBarcode(barcode209, configs);
    expect(res209?.configId).toBe('cfg-long-active');
    expect(res209?.valueType).toBe('price');
    if (res209?.valueType === 'price') {
      expect(res209.productCode).toBe('1234');
      expect(res209.pricePiastres).toBe(500n);
    }
  });

  it('handles all valueDecimals (0..4) for both weight and price with half-up rounding', () => {
    const makeCfg = (
      valueType: 'weight' | 'price',
      valueDecimals: number,
    ): ScaleBarcodeConfigLike => ({
      name: `${valueType}-${valueDecimals}`,
      prefix: '24',
      barcodeLength: 12,
      productCodeLength: 4,
      valueType,
      valueLength: 6,
      valueDecimals,
      hasCheckDigit: false,
      isActive: true,
    });

    // Weight decimals 0..4
    const w0 = parseScaleBarcode('241111000005', [makeCfg('weight', 0)]);
    expect(w0?.valueType === 'weight' && w0.quantityMilli).toBe(5000n);

    const w1 = parseScaleBarcode('241111000015', [makeCfg('weight', 1)]);
    expect(w1?.valueType === 'weight' && w1.quantityMilli).toBe(1500n);

    const w2 = parseScaleBarcode('241111000125', [makeCfg('weight', 2)]);
    expect(w2?.valueType === 'weight' && w2.quantityMilli).toBe(1250n);

    const w4RoundDown = parseScaleBarcode('241111003354', [
      makeCfg('weight', 4),
    ]);
    expect(
      w4RoundDown?.valueType === 'weight' && w4RoundDown.quantityMilli,
    ).toBe(335n);

    const w4RoundUp = parseScaleBarcode('241111003355', [makeCfg('weight', 4)]);
    expect(w4RoundUp?.valueType === 'weight' && w4RoundUp.quantityMilli).toBe(
      336n,
    );

    // Price decimals 0..4
    const p0 = parseScaleBarcode('241111000045', [makeCfg('price', 0)]);
    expect(p0?.valueType === 'price' && p0.pricePiastres).toBe(4500n);

    const p1 = parseScaleBarcode('241111000455', [makeCfg('price', 1)]);
    expect(p1?.valueType === 'price' && p1.pricePiastres).toBe(4550n);

    const p3RoundUp = parseScaleBarcode('241111045505', [makeCfg('price', 3)]);
    expect(p3RoundUp?.valueType === 'price' && p3RoundUp.pricePiastres).toBe(
      4551n,
    );

    const p4RoundUp = parseScaleBarcode('241111455050', [makeCfg('price', 4)]);
    expect(p4RoundUp?.valueType === 'price' && p4RoundUp.pricePiastres).toBe(
      4551n,
    );
  });
});

describe('inferScaleBarcodeConfigFromSample', () => {
  it('infers EAN-13 weight config from a scanned sample label', () => {
    const sample = makeEan13('201234500350');
    const result = inferScaleBarcodeConfigFromSample({
      sampleBarcode: sample,
      knownProductCode: '12345',
      valueType: 'weight',
      knownValueStr: '0.350',
      name: 'Deli Scale',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config).toEqual({
        name: 'Deli Scale',
        prefix: '20',
        barcodeLength: 13,
        productCodeLength: 5,
        valueType: 'weight',
        valueLength: 5,
        valueDecimals: 3,
        hasCheckDigit: true,
        isActive: true,
      });
      expect(result.preview.valueType).toBe('weight');
      if (result.preview.valueType === 'weight') {
        expect(result.preview.quantityMilli).toBe(350n);
        expect(result.preview.quantity).toBe('0.350');
      }
    }
  });

  it('infers EAN-13 price config from a scanned sample label', () => {
    const sample = makeEan13('219988104550');
    const result = inferScaleBarcodeConfigFromSample({
      sampleBarcode: sample,
      knownProductCode: '99881',
      valueType: 'price',
      knownValueStr: '45.5',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config).toEqual({
        name: 'Scale 21',
        prefix: '21',
        barcodeLength: 13,
        productCodeLength: 5,
        valueType: 'price',
        valueLength: 5,
        valueDecimals: 2,
        hasCheckDigit: true,
        isActive: true,
      });
      expect(result.preview.valueType).toBe('price');
      if (result.preview.valueType === 'price') {
        expect(result.preview.pricePiastres).toBe(4550n);
      }
    }
  });

  it('infers non-EAN-13 layout without check digit and handles repeated digits in prefix', () => {
    // Prefix '201', code '012', value '001250' (1.250 kg), length 12, no check digit
    const result = inferScaleBarcodeConfigFromSample({
      sampleBarcode: '201012001250',
      knownProductCode: '012',
      valueType: 'weight',
      knownValueStr: '1.25',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.prefix).toBe('201');
      expect(result.config.productCodeLength).toBe(3);
      expect(result.config.valueLength).toBe(6);
      expect(result.config.valueDecimals).toBe(3);
      expect(result.config.hasCheckDigit).toBe(false);
    }
  });

  it('returns error on invalid inputs or mismatched product code / value', () => {
    expect(
      inferScaleBarcodeConfigFromSample({
        sampleBarcode: '1234',
        knownProductCode: '12',
        valueType: 'weight',
        knownValueStr: '1.000',
      }).ok,
    ).toBe(false);

    expect(
      inferScaleBarcodeConfigFromSample({
        sampleBarcode: makeEan13('201234500350'),
        knownProductCode: 'abc',
        valueType: 'weight',
        knownValueStr: '0.350',
      }).ok,
    ).toBe(false);

    expect(
      inferScaleBarcodeConfigFromSample({
        sampleBarcode: makeEan13('201234500350'),
        knownProductCode: '12345',
        valueType: 'weight',
        knownValueStr: '0.35012',
      }).ok,
    ).toBe(false);

    // Wrong product code
    expect(
      inferScaleBarcodeConfigFromSample({
        sampleBarcode: makeEan13('201234500350'),
        knownProductCode: '99999',
        valueType: 'weight',
        knownValueStr: '0.350',
      }).ok,
    ).toBe(false);

    // Mismatched value
    expect(
      inferScaleBarcodeConfigFromSample({
        sampleBarcode: makeEan13('201234500350'),
        knownProductCode: '12345',
        valueType: 'weight',
        knownValueStr: '0.999',
      }).ok,
    ).toBe(false);

    // Product code at index 0 leaves no prefix
    expect(
      inferScaleBarcodeConfigFromSample({
        sampleBarcode: '123450003500',
        knownProductCode: '12345',
        valueType: 'weight',
        knownValueStr: '0.350',
      }).ok,
    ).toBe(false);
  });
});
