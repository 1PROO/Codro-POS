import { describe, expect, it } from 'vitest';
import {
  createUserRequestSchema,
  loginRequestSchema,
  updateUserRequestSchema,
  uuidParamSchema,
} from './auth.ts';

describe('shared auth zod schemas', () => {
  it('accepts valid login credentials and normalizes username', () => {
    const parsed = loginRequestSchema.parse({
      username: '  Cashier.One ',
      password: 'secret123',
    });
    expect(parsed).toEqual({
      username: 'cashier.one',
      password: 'secret123',
    });
  });

  it('rejects unknown fields on loginRequestSchema (.strict)', () => {
    const res = loginRequestSchema.safeParse({
      username: 'owner',
      password: 'password123',
      storeId: '00000000-0000-0000-0000-000000000000',
    });
    expect(res.success).toBe(false);
  });

  it('allows creating manager and cashier, rejects creating owner or extra fields', () => {
    const ok = createUserRequestSchema.safeParse({
      username: 'mgr_1',
      fullName: 'أحمد محمد',
      role: 'manager',
      password: 'Password123!',
    });
    expect(ok.success).toBe(true);

    const ownerAttempt = createUserRequestSchema.safeParse({
      username: 'owner2',
      fullName: 'Owner Two',
      role: 'owner',
      password: 'Password123!',
    });
    expect(ownerAttempt.success).toBe(false);

    const extraField = createUserRequestSchema.safeParse({
      username: 'cashier1',
      fullName: 'Cashier One',
      role: 'cashier',
      password: 'Password123!',
      isActive: false,
    });
    expect(extraField.success).toBe(false);
  });

  it('rejects empty patch and extra fields on updateUserRequestSchema', () => {
    expect(updateUserRequestSchema.safeParse({}).success).toBe(false);
    expect(
      updateUserRequestSchema.safeParse({
        isActive: false,
        storeId: '00000000-0000-0000-0000-000000000000',
      }).success,
    ).toBe(false);
    expect(updateUserRequestSchema.safeParse({ isActive: false }).success).toBe(
      true,
    );
  });

  it('validates uuid params', () => {
    expect(
      uuidParamSchema.safeParse('550e8400-e29b-41d4-a716-446655440000').success,
    ).toBe(true);
    expect(uuidParamSchema.safeParse('not-a-uuid').success).toBe(false);
  });
});
