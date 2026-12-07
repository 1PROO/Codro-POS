import {
  DEFAULT_STORE_FEATURES,
  STORE_FEATURE_KEYS,
  STORE_SEQUENCE_TYPES,
} from '@codro/shared';
import type { DbOrTx } from './client.ts';
import { storeFeatures, storeSequences, storeSettings } from './schema.ts';

/**
 * Idempotently initializes default settings, feature toggles, and invoice
 * sequences for a newly created store inside a single transaction (or nested
 * savepoint when called inside an existing transaction).
 */
export async function initializeStore(
  db: DbOrTx,
  storeId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(storeSettings)
      .values({ storeId })
      .onConflictDoNothing({ target: storeSettings.storeId });

    const now = new Date();
    await tx
      .insert(storeFeatures)
      .values(
        STORE_FEATURE_KEYS.map((featureKey) => {
          const enabled = DEFAULT_STORE_FEATURES[featureKey];
          return {
            storeId,
            featureKey,
            enabled,
            enabledAt: enabled ? now : null,
            enabledBy: null,
          };
        }),
      )
      .onConflictDoNothing({
        target: [storeFeatures.storeId, storeFeatures.featureKey],
      });

    await tx
      .insert(storeSequences)
      .values(
        STORE_SEQUENCE_TYPES.map((sequenceType) => ({
          storeId,
          sequenceType,
          lastValue: 0n,
        })),
      )
      .onConflictDoNothing({
        target: [storeSequences.storeId, storeSequences.sequenceType],
      });
  });
}
