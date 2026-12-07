/**
 * Deterministic PRNG interface backed by 32-bit integer arithmetic so any given
 * seed produces the exact same sequence across platforms and runs.
 */
export interface SeededPrng {
  /** Returns a deterministic pseudo-random float in `[0, 1)`. */
  next(): number;
  /** Returns a deterministic integer in `[min, max]` (inclusive). */
  nextInt(min: number, max: number): number;
  /** Picks one element deterministically from a non-empty array. */
  pick<T>(arr: readonly T[]): T;
  /** Returns `true` with probability `p` in `[0, 1]`. */
  chance(p: number): boolean;
}

/**
 * Creates a deterministic Mulberry32 pseudo-random number generator.
 */
export function createSeededPrng(seed: number): SeededPrng {
  if (!Number.isInteger(seed)) {
    throw new RangeError(`PRNG seed must be an integer, got: ${String(seed)}`);
  }

  let state = seed >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const nextInt = (min: number, max: number): number => {
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max) {
      throw new RangeError(
        `Invalid nextInt range [${String(min)}, ${String(max)}]`,
      );
    }
    const span = max - min + 1;
    return min + Math.floor(next() * span);
  };

  const pick = <T>(arr: readonly T[]): T => {
    if (arr.length === 0) {
      throw new RangeError('Cannot pick from an empty array');
    }
    const item = arr[nextInt(0, arr.length - 1)];
    if (item === undefined) {
      throw new Error('Unexpected undefined item from non-empty array');
    }
    return item;
  };

  const chance = (p: number): boolean => {
    if (p <= 0) return false;
    if (p >= 1) return true;
    return next() < p;
  };

  return { next, nextInt, pick, chance };
}
