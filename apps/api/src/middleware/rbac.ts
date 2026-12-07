import {
  and,
  eq,
  gt,
  isNull,
  sessions,
  storeFeatures,
  stores,
  users,
  type Database,
} from '@codro/db';
import type { StoreFeatureKey, UserRole } from '@codro/shared';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import type { AppConfigEnv } from '../config/env.ts';
import { jsonError, toSafeUser } from '../lib/http.ts';
import { hashSessionToken, parseCookieHeader } from '../lib/session-token.ts';
import type { AppEnv, AuthContext } from '../types.ts';

export type RoutePolicy =
  | { readonly access: 'public' }
  | { readonly access: 'authenticated'; readonly roles: readonly UserRole[] };

export const CORE_ROUTE_POLICIES: Readonly<Record<string, RoutePolicy>> = {
  'GET /api/health': { access: 'public' },
  'POST /api/auth/login': { access: 'public' },
  'POST /api/auth/logout': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'GET /api/me': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'GET /api/users': { access: 'authenticated', roles: ['owner'] },
  'POST /api/users': { access: 'authenticated', roles: ['owner'] },
  'PATCH /api/users/:id': { access: 'authenticated', roles: ['owner'] },

  // Phase 3: Store Features & Settings
  'GET /api/store/features': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'PATCH /api/store/features/:key': {
    access: 'authenticated',
    roles: ['owner'],
  },
  'GET /api/store/settings': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'PATCH /api/store/settings': {
    access: 'authenticated',
    roles: ['owner'],
  },

  // Phase 3: Categories
  'GET /api/categories': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'POST /api/categories': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
  'PATCH /api/categories/:id': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
  'DELETE /api/categories/:id': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },

  // Phase 3: Products, Barcodes & CSV Import
  'GET /api/products': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'GET /api/products/lookup/:barcode': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'POST /api/products/import-csv': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
  'GET /api/products/:id': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'POST /api/products': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
  'PATCH /api/products/:id': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
  'DELETE /api/products/:id': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
  'POST /api/products/:id/barcodes': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
  'DELETE /api/products/:id/barcodes/:barcodeId': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },

  // Phase 3: Scale Configs
  'GET /api/scale-configs/presets': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'GET /api/scale-configs': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'POST /api/scale-configs/infer': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
  'POST /api/scale-configs': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
  'PATCH /api/scale-configs/:id': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
  'DELETE /api/scale-configs/:id': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },

  // Phase 3: Stock Receiving & Movements
  'POST /api/stock/receive': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
  'GET /api/stock/movements': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
};

/**
 * Phase 4 route policy specification for Wave 2 (`p4-sale-core`) to merge into
 * `CORE_ROUTE_POLICIES` when the corresponding routes are registered in `app.ts`.
 */
export const PHASE4_ROUTE_POLICY_SPEC: Readonly<Record<string, RoutePolicy>> = {
  'POST /api/shifts/open': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'GET /api/shifts/current': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'POST /api/sales': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'GET /api/sales': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
  'GET /api/sales/:id': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
};

export const PROBE_ROUTE_POLICIES: Readonly<Record<string, RoutePolicy>> = {
  'GET /api/probes/manager-only': {
    access: 'authenticated',
    roles: ['owner', 'manager'],
  },
  'GET /api/probes/users/:userId/summary': {
    access: 'authenticated',
    roles: ['owner', 'manager', 'cashier'],
  },
};

export function areProbesEnabled(nodeEnv: AppConfigEnv['NODE_ENV']): boolean {
  return nodeEnv === 'development' || nodeEnv === 'test';
}

export function getExpectedRoutePolicies(
  nodeEnv: AppConfigEnv['NODE_ENV'],
): Readonly<Record<string, RoutePolicy>> {
  if (areProbesEnabled(nodeEnv)) {
    return { ...CORE_ROUTE_POLICIES, ...PROBE_ROUTE_POLICIES };
  }
  return CORE_ROUTE_POLICIES;
}

export interface PolicyDeps {
  db: Database;
  env: AppConfigEnv;
  registeredPolicies: Map<string, RoutePolicy>;
}

const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

export function securityHeadersMiddleware(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'no-store');
  };
}

export function originGuardMiddleware(
  env: AppConfigEnv,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const origin = c.req.header('origin');
    if (origin) {
      if (origin !== env.CORS_ORIGIN && MUTATING_METHODS.has(c.req.method)) {
        return jsonError(
          c,
          403,
          'INVALID_ORIGIN',
          'Cross-origin mutating request rejected',
        );
      }
      if (origin === env.CORS_ORIGIN) {
        c.header('Access-Control-Allow-Origin', env.CORS_ORIGIN);
        c.header('Access-Control-Allow-Credentials', 'true');
        c.header('Vary', 'Origin');
      }
    }
    await next();
  };
}

export function denyByDefaultMiddleware(
  registeredPolicies: Map<string, RoutePolicy>,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const matched = matchedRoutes(c).filter(
      (route) => !(route.method === 'ALL' && route.path === '/api/*'),
    );

    if (matched.length > 0) {
      const concrete = matched[matched.length - 1];
      if (!concrete) {
        return jsonError(
          c,
          403,
          'POLICY_MISSING',
          'Route has no authorization policy',
        );
      }
      const key = `${concrete.method.toUpperCase()} ${concrete.path}`;
      const policy = registeredPolicies.get(key);
      if (!policy) {
        return jsonError(
          c,
          403,
          'POLICY_MISSING',
          `Route "${key}" has no authorization policy`,
        );
      }
      if (policy.access === 'authenticated' && policy.roles.length === 0) {
        return jsonError(
          c,
          403,
          'POLICY_MISSING',
          `Route "${key}" has an empty role policy`,
        );
      }
    }

    await next();
  };
}

export function createPolicyEnforcer(
  deps: PolicyDeps,
  policy: RoutePolicy,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (policy.access === 'public') {
      await next();
      return;
    }

    if (policy.roles.length === 0) {
      return jsonError(c, 403, 'FORBIDDEN', 'No roles permitted for route');
    }

    const rawToken = parseCookieHeader(
      c.req.header('cookie'),
      deps.env.SESSION_COOKIE_NAME,
    );
    if (!rawToken) {
      return jsonError(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const tokenHash = hashSessionToken(rawToken);
    const now = new Date();

    const rows = await deps.db
      .select({
        sessionId: sessions.id,
        user: users,
        storeId: stores.id,
        storeNameAr: stores.nameAr,
        storeNameEn: stores.nameEn,
      })
      .from(sessions)
      .innerJoin(
        users,
        and(eq(sessions.userId, users.id), eq(sessions.storeId, users.storeId)),
      )
      .innerJoin(stores, eq(sessions.storeId, stores.id))
      .where(
        and(
          eq(sessions.tokenHash, tokenHash),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, now),
          eq(users.isActive, true),
          isNull(users.deletedAt),
        ),
      )
      .limit(1);

    const record = rows[0];
    if (!record) {
      return jsonError(c, 401, 'UNAUTHORIZED', 'Invalid or expired session');
    }

    if (!policy.roles.includes(record.user.role)) {
      return jsonError(c, 403, 'FORBIDDEN', 'Insufficient role permissions');
    }

    const auth: AuthContext = {
      sessionId: record.sessionId,
      storeId: record.storeId,
      userId: record.user.id,
      role: record.user.role,
      user: toSafeUser(record.user),
      store: {
        id: record.storeId,
        nameAr: record.storeNameAr,
        nameEn: record.storeNameEn,
      },
    };

    c.set('auth', auth);
    await next();
  };
}

/**
 * Enforces a per-store feature toggle on the server.
 * Must run after `createPolicyEnforcer` so `c.get('auth')` is populated.
 */
export function requireFeature(
  db: Database,
  featureKey: StoreFeatureKey,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (!auth) {
      return jsonError(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rows = await db
      .select({ enabled: storeFeatures.enabled })
      .from(storeFeatures)
      .where(
        and(
          eq(storeFeatures.storeId, auth.storeId),
          eq(storeFeatures.featureKey, featureKey),
        ),
      )
      .limit(1);

    if (!rows[0]?.enabled) {
      return jsonError(
        c,
        403,
        'FEATURE_DISABLED',
        `Feature "${featureKey}" is disabled for this store`,
      );
    }

    await next();
  };
}

export function registerPolicyRoute(
  app: Hono<AppEnv>,
  deps: PolicyDeps,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  policy: RoutePolicy,
  handler: (c: Context<AppEnv>) => Response | Promise<Response>,
): void;
export function registerPolicyRoute(
  app: Hono<AppEnv>,
  deps: PolicyDeps,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  policy: RoutePolicy,
  middleware: MiddlewareHandler<AppEnv>,
  handler: (c: Context<AppEnv>) => Response | Promise<Response>,
): void;
export function registerPolicyRoute(
  app: Hono<AppEnv>,
  deps: PolicyDeps,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  policy: RoutePolicy,
  first:
    | MiddlewareHandler<AppEnv>
    | ((c: Context<AppEnv>) => Response | Promise<Response>),
  second?: (c: Context<AppEnv>) => Response | Promise<Response>,
): void {
  const key = `${method} ${path}`;
  deps.registeredPolicies.set(key, policy);
  if (second) {
    app.on(
      method,
      path,
      createPolicyEnforcer(deps, policy),
      first as MiddlewareHandler<AppEnv>,
      second,
    );
  } else {
    app.on(
      method,
      path,
      createPolicyEnforcer(deps, policy),
      first as (c: Context<AppEnv>) => Response | Promise<Response>,
    );
  }
}
