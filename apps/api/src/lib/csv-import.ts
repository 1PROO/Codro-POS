import {
  and,
  categories,
  eq,
  isNull,
  productBarcodes,
  products,
  stockLevels,
  stockMovements,
  storeFeatures,
  type Database,
} from '@codro/db';
import {
  barcodeSchema,
  dbQuantityStringSchema,
  formatMilli,
  nonNegativePiastresSchema,
  parseQuantityToMilli,
  positiveDbQuantityStringSchema,
  PRODUCT_SOLD_BY,
  PRODUCT_UNIT_TYPES,
  skuSchema,
  slugSchema,
  type ApiErrorCode,
  type ImportCsvResponse,
  type ImportCsvRowError,
} from '@codro/shared';
import { z } from 'zod';
import { writeAuditLog } from './audit.ts';

export class InvalidCsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidCsvError';
  }
}

const EXPECTED_CSV_COLUMNS = [
  'sku',
  'name_ar',
  'name_en',
  'slug',
  'category_slug',
  'sold_by',
  'unit_type',
  'cost_price_piastres',
  'selling_price_piastres',
  'barcode',
  'pack_quantity',
  'initial_stock',
  'is_published',
] as const;

const REQUIRED_CSV_COLUMNS = [
  'sku',
  'name_ar',
  'slug',
  'cost_price_piastres',
  'selling_price_piastres',
] as const;

const KNOWN_COLUMN_SET = new Set<string>(EXPECTED_CSV_COLUMNS);

const STRICT_INT_RE = /^\d+$/;

const csvRowSchema = z
  .object({
    sku: skuSchema,
    nameAr: z.string().trim().min(1).max(200),
    nameEn: z.string().trim().min(1).max(200).nullable(),
    slug: slugSchema,
    categorySlug: slugSchema.nullable(),
    soldBy: z.enum(PRODUCT_SOLD_BY),
    unitType: z.enum(PRODUCT_UNIT_TYPES),
    costPricePiastres: nonNegativePiastresSchema,
    sellingPricePiastres: nonNegativePiastresSchema,
    barcode: barcodeSchema.nullable(),
    packQuantity: positiveDbQuantityStringSchema,
    initialStock: dbQuantityStringSchema,
    isPublished: z.boolean(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.soldBy === 'unit' && data.unitType !== 'piece') {
      ctx.addIssue({
        code: 'custom',
        path: ['unitType'],
        message: 'Products sold by unit must use unit_type "piece"',
      });
    }
    if (data.soldBy === 'weight' && data.unitType === 'piece') {
      ctx.addIssue({
        code: 'custom',
        path: ['unitType'],
        message: 'Products sold by weight must use unit_type "kg" or "g"',
      });
    }
  });

/**
 * Parses RFC-4180 CSV text (supporting UTF-8 BOM, CRLF/LF/CR, quoted fields,
 * embedded commas/newlines, and doubled quotes `""`).
 */
export function parseCsv(csvText: string): string[][] {
  const input = csvText.startsWith('\uFEFF') ? csvText.slice(1) : csvText;
  if (input.length === 0) {
    throw new InvalidCsvError('CSV content is empty');
  }

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
          const next = input[i + 1];
          if (
            next !== undefined &&
            next !== ',' &&
            next !== '\r' &&
            next !== '\n'
          ) {
            throw new InvalidCsvError(
              'Unexpected character after closing quote in CSV',
            );
          }
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (fieldStarted) {
        throw new InvalidCsvError('Unexpected quote inside unquoted CSV field');
      }
      inQuotes = true;
      fieldStarted = true;
      continue;
    }

    if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
      fieldStarted = false;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[i + 1] === '\n') {
        i += 1;
      }
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      fieldStarted = false;
      continue;
    }

    currentField += ch;
    fieldStarted = true;
  }

  if (inQuotes) {
    throw new InvalidCsvError('Unclosed quoted field in CSV');
  }

  if (fieldStarted || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  // Drop trailing blank lines (e.g., from final newline).
  while (
    rows.length > 0 &&
    rows[rows.length - 1]!.every((cell) => cell.trim() === '')
  ) {
    rows.pop();
  }

  return rows;
}

function parsePiastresCell(raw: string): number {
  const trimmed = raw.trim();
  if (!STRICT_INT_RE.test(trimmed)) {
    return Number.NaN;
  }
  const num = Number(trimmed);
  return Number.isSafeInteger(num) ? num : Number.NaN;
}

function parseBooleanCell(raw: string): boolean | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized === '' || normalized === 'false' || normalized === '0') {
    return false;
  }
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  return null;
}

function extractPgConstraint(error: unknown): {
  code: string | undefined;
  constraint: string | undefined;
} {
  if (typeof error !== 'object' || error === null) {
    return { code: undefined, constraint: undefined };
  }
  const rec = error as {
    code?: unknown;
    constraint?: unknown;
    cause?: unknown;
  };
  if (typeof rec.code === 'string') {
    return {
      code: rec.code,
      constraint:
        typeof rec.constraint === 'string' ? rec.constraint : undefined,
    };
  }
  if (typeof rec.cause === 'object' && rec.cause !== null) {
    const cause = rec.cause as { code?: unknown; constraint?: unknown };
    return {
      code: typeof cause.code === 'string' ? cause.code : undefined,
      constraint:
        typeof cause.constraint === 'string' ? cause.constraint : undefined,
    };
  }
  return { code: undefined, constraint: undefined };
}

function mapUniqueConstraintToRowError(constraint: string | undefined): {
  field: string;
  code: ApiErrorCode;
  message: string;
} {
  if (constraint === 'products_store_sku_active_idx') {
    return {
      field: 'sku',
      code: 'DUPLICATE_SKU',
      message: 'SKU already exists in this store',
    };
  }
  if (constraint === 'products_store_slug_active_idx') {
    return {
      field: 'slug',
      code: 'DUPLICATE_SLUG',
      message: 'Slug already exists in this store',
    };
  }
  if (constraint === 'product_barcodes_store_barcode_active_idx') {
    return {
      field: 'barcode',
      code: 'DUPLICATE_BARCODE',
      message: 'Barcode already exists in this store',
    };
  }
  return {
    field: 'sku',
    code: 'CONFLICT',
    message: 'Duplicate value conflicts with existing product',
  };
}

export async function importProductsFromCsv(params: {
  db: Database;
  storeId: string;
  actorId: string;
  csvText: string;
  ipAddress: string;
}): Promise<ImportCsvResponse> {
  const rows = parseCsv(params.csvText);
  if (rows.length < 2) {
    throw new InvalidCsvError(
      'CSV must contain a header row and at least one data row',
    );
  }

  const headerRow = rows[0]!.map((cell) => cell.trim().toLowerCase());
  const headerSet = new Set<string>();
  for (const col of headerRow) {
    if (!col) {
      throw new InvalidCsvError('CSV header cannot contain empty column names');
    }
    if (!KNOWN_COLUMN_SET.has(col)) {
      throw new InvalidCsvError(`Unknown CSV column "${col}"`);
    }
    if (headerSet.has(col)) {
      throw new InvalidCsvError(`Duplicate CSV column "${col}"`);
    }
    headerSet.add(col);
  }

  for (const requiredCol of REQUIRED_CSV_COLUMNS) {
    if (!headerSet.has(requiredCol)) {
      throw new InvalidCsvError(`Missing required CSV column "${requiredCol}"`);
    }
  }

  const colIndex = new Map<string, number>();
  headerRow.forEach((col, idx) => colIndex.set(col, idx));
  const getCell = (row: string[], col: string): string => {
    const idx = colIndex.get(col);
    return idx !== undefined ? (row[idx] ?? '').trim() : '';
  };

  const dataRows = rows.slice(1);
  const errors: ImportCsvRowError[] = [];
  let createdCount = 0;
  let skippedCount = 0;

  await params.db.transaction(async (tx) => {
    const [weightedFeature] = await tx
      .select({ enabled: storeFeatures.enabled })
      .from(storeFeatures)
      .where(
        and(
          eq(storeFeatures.storeId, params.storeId),
          eq(storeFeatures.featureKey, 'weighted_items'),
        ),
      )
      .limit(1);

    const weightedEnabled = Boolean(weightedFeature?.enabled);

    const activeCategories = await tx
      .select({ id: categories.id, slug: categories.slug })
      .from(categories)
      .where(
        and(
          eq(categories.storeId, params.storeId),
          isNull(categories.deletedAt),
        ),
      );
    const categoryBySlug = new Map(activeCategories.map((c) => [c.slug, c.id]));

    for (let i = 0; i < dataRows.length; i += 1) {
      const row = dataRows[i]!;
      const rowNumber = i + 2;
      const rawSku = getCell(row, 'sku') || undefined;

      if (row.length !== headerRow.length) {
        skippedCount += 1;
        errors.push({
          rowNumber,
          ...(rawSku !== undefined ? { sku: rawSku } : {}),
          code: 'VALIDATION_ERROR',
          message: `Expected ${headerRow.length} columns, got ${row.length}`,
        });
        continue;
      }

      const rawIsPublished = getCell(row, 'is_published');
      const parsedIsPublished = parseBooleanCell(rawIsPublished);
      if (parsedIsPublished === null) {
        skippedCount += 1;
        errors.push({
          rowNumber,
          ...(rawSku !== undefined ? { sku: rawSku } : {}),
          field: 'is_published',
          code: 'VALIDATION_ERROR',
          message: 'is_published must be true, false, 1, or 0',
        });
        continue;
      }

      const rawSoldBy = getCell(row, 'sold_by') || 'unit';
      const rawUnitType =
        getCell(row, 'unit_type') || (rawSoldBy === 'weight' ? 'kg' : 'piece');
      const rawNameEn = getCell(row, 'name_en');
      const rawCategorySlug = getCell(row, 'category_slug');
      const rawBarcode = getCell(row, 'barcode');
      const rawPackQuantity = getCell(row, 'pack_quantity') || '1.000';
      const rawInitialStock = getCell(row, 'initial_stock') || '0.000';

      const candidate = {
        sku: getCell(row, 'sku'),
        nameAr: getCell(row, 'name_ar'),
        nameEn: rawNameEn.length > 0 ? rawNameEn : null,
        slug: getCell(row, 'slug'),
        categorySlug:
          rawCategorySlug.length > 0 ? rawCategorySlug.toLowerCase() : null,
        soldBy: rawSoldBy,
        unitType: rawUnitType,
        costPricePiastres: parsePiastresCell(
          getCell(row, 'cost_price_piastres'),
        ),
        sellingPricePiastres: parsePiastresCell(
          getCell(row, 'selling_price_piastres'),
        ),
        barcode: rawBarcode.length > 0 ? rawBarcode : null,
        packQuantity: rawPackQuantity,
        initialStock: rawInitialStock,
        isPublished: parsedIsPublished,
      };

      const parsed = csvRowSchema.safeParse(candidate);
      if (!parsed.success) {
        skippedCount += 1;
        const firstIssue = parsed.error.issues[0];
        const field = firstIssue?.path.join('.');
        errors.push({
          rowNumber,
          ...(rawSku !== undefined ? { sku: rawSku } : {}),
          ...(field ? { field } : {}),
          code: 'VALIDATION_ERROR',
          message: firstIssue?.message ?? 'Row validation failed',
        });
        continue;
      }

      const validRow = parsed.data;

      if (validRow.soldBy === 'weight' && !weightedEnabled) {
        skippedCount += 1;
        errors.push({
          rowNumber,
          sku: validRow.sku,
          field: 'sold_by',
          code: 'FEATURE_DISABLED',
          message: 'Weighted items feature is disabled for this store',
        });
        continue;
      }

      let categoryId: string | null = null;
      if (validRow.categorySlug !== null) {
        const matchedCat = categoryBySlug.get(validRow.categorySlug);
        if (!matchedCat) {
          skippedCount += 1;
          errors.push({
            rowNumber,
            sku: validRow.sku,
            field: 'category_slug',
            code: 'CATEGORY_NOT_FOUND',
            message: `Active category with slug "${validRow.categorySlug}" not found`,
          });
          continue;
        }
        categoryId = matchedCat;
      }

      try {
        await tx.transaction(async (sp) => {
          const [insertedProduct] = await sp
            .insert(products)
            .values({
              storeId: params.storeId,
              categoryId,
              sku: validRow.sku,
              nameAr: validRow.nameAr,
              nameEn: validRow.nameEn,
              images: [],
              slug: validRow.slug,
              isPublished: validRow.isPublished,
              soldBy: validRow.soldBy,
              unitType: validRow.unitType,
              costPricePiastres: BigInt(validRow.costPricePiastres),
              sellingPricePiastres: BigInt(validRow.sellingPricePiastres),
              trackInventory: true,
              vatRateBps: 0,
            })
            .returning();

          if (!insertedProduct) {
            throw new Error('Failed to insert product from CSV');
          }

          if (validRow.barcode !== null) {
            await sp.insert(productBarcodes).values({
              storeId: params.storeId,
              productId: insertedProduct.id,
              barcode: validRow.barcode,
              packQuantity: formatMilli(
                parseQuantityToMilli(validRow.packQuantity),
              ),
              isPrimary: true,
            });
          }

          const initialStockStr = formatMilli(
            parseQuantityToMilli(validRow.initialStock),
          );
          await sp.insert(stockLevels).values({
            storeId: params.storeId,
            productId: insertedProduct.id,
            quantity: initialStockStr,
          });

          if (parseQuantityToMilli(validRow.initialStock) > 0n) {
            await sp.insert(stockMovements).values({
              storeId: params.storeId,
              productId: insertedProduct.id,
              movementType: 'adjustment',
              quantityDelta: initialStockStr,
              quantityBefore: '0.000',
              quantityAfter: initialStockStr,
              unitCostPiastres: insertedProduct.costPricePiastres,
              referenceType: 'csv_import',
              referenceId: insertedProduct.id,
              reason: 'Initial stock from CSV import',
              createdBy: params.actorId,
            });
          }
        });

        createdCount += 1;
      } catch (err) {
        const pgErr = extractPgConstraint(err);
        if (pgErr.code === '23505') {
          skippedCount += 1;
          const mapped = mapUniqueConstraintToRowError(pgErr.constraint);
          errors.push({
            rowNumber,
            sku: validRow.sku,
            field: mapped.field,
            code: mapped.code,
            message: mapped.message,
          });
          continue;
        }
        throw err;
      }
    }

    await writeAuditLog(tx, {
      storeId: params.storeId,
      actorId: params.actorId,
      action: 'products.csv_imported',
      entityType: 'product',
      entityId: params.storeId,
      metadata: {
        totalRows: dataRows.length,
        createdCount,
        updatedCount: 0,
        skippedCount,
        errorCount: errors.length,
      },
      ipAddress: params.ipAddress,
    });
  });

  return {
    totalRows: dataRows.length,
    createdCount,
    updatedCount: 0,
    skippedCount,
    errors,
  };
}
