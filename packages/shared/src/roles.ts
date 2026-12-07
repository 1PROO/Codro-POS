export const USER_ROLES = ['owner', 'manager', 'cashier'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const CREATABLE_USER_ROLES = ['manager', 'cashier'] as const;
export type CreatableUserRole = (typeof CREATABLE_USER_ROLES)[number];
