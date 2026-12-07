import { hash, verify, type Algorithm, type Options } from '@node-rs/argon2';

// Algorithm.Argon2id === 2 (avoiding ambient const enum value access under isolatedModules)
const ARGON2ID_ALGORITHM = 2 as Algorithm;

const ARGON2_OPTIONS: Options = {
  algorithm: ARGON2ID_ALGORITHM,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

let dummyHashPromise: Promise<string> | null = null;

function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hash(
      'codro-pos-dummy-password-for-timing-normalization',
      ARGON2_OPTIONS,
    );
  }
  return dummyHashPromise;
}

export async function hashPassword(plainPassword: string): Promise<string> {
  return hash(plainPassword, ARGON2_OPTIONS);
}

export async function verifyPassword(
  storedHash: string,
  candidatePassword: string,
): Promise<boolean> {
  try {
    return await verify(storedHash, candidatePassword, ARGON2_OPTIONS);
  } catch {
    return false;
  }
}

export async function verifyDummyPassword(
  candidatePassword: string,
): Promise<void> {
  const dummy = await getDummyHash();
  await verifyPassword(dummy, candidatePassword);
}
