import { z } from 'zod';
import { CREATABLE_USER_ROLES, USER_ROLES, type UserRole } from './roles.ts';

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_.-]{3,50}$/, {
    message:
      'Username must be 3-50 characters using lowercase letters, digits, _, ., or -',
  });

export const passwordSchema = z.string().min(8).max(128);

export const uuidParamSchema = z.uuid();

export const loginRequestSchema = z
  .object({
    username: usernameSchema,
    password: z.string().min(1).max(128),
  })
  .strict();

export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const createUserRequestSchema = z
  .object({
    username: usernameSchema,
    fullName: z.string().trim().min(2).max(120),
    role: z.enum(CREATABLE_USER_ROLES),
    password: passwordSchema,
  })
  .strict();

export type CreateUserRequest = z.infer<typeof createUserRequestSchema>;

export const updateUserRequestSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120).optional(),
    role: z.enum(USER_ROLES).optional(),
    isActive: z.boolean().optional(),
    password: passwordSchema.optional(),
  })
  .strict()
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'At least one field must be provided',
  });

export type UpdateUserRequest = z.infer<typeof updateUserRequestSchema>;

export interface SafeUser {
  id: string;
  storeId: string;
  username: string;
  fullName: string;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StoreSummary {
  id: string;
  nameAr: string;
  nameEn: string | null;
}

export interface MeResponse {
  user: SafeUser;
  store: StoreSummary;
}

export const API_ERROR_CODES = [
  'INVALID_JSON',
  'VALIDATION_ERROR',
  'INVALID_CREDENTIALS',
  'RATE_LIMITED',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'FEATURE_DISABLED',
  'POLICY_MISSING',
  'INVALID_ORIGIN',
  'NOT_FOUND',
  'PRODUCT_NOT_FOUND',
  'CATEGORY_NOT_FOUND',
  'SALE_NOT_FOUND',
  'SCALE_CONFIG_NOT_FOUND',
  'CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'SHIFT_NOT_OPEN',
  'SHIFT_ALREADY_OPEN',
  'DISCOUNT_LIMIT_EXCEEDED',
  'PAYMENT_INSUFFICIENT',
  'USERNAME_TAKEN',
  'DUPLICATE_SKU',
  'DUPLICATE_SLUG',
  'DUPLICATE_BARCODE',
  'DUPLICATE_PREFIX',
  'INSUFFICIENT_STOCK',
  'INVALID_CSV',
  'CANNOT_DEACTIVATE_SELF',
  'LAST_OWNER_REQUIRED',
  'INTERNAL_ERROR',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export interface ApiErrorResponse {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: unknown;
  };
}
