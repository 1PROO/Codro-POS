import type { Database } from '@codro/db';
import { Hono } from 'hono';
import type { AppConfigEnv } from './config/env.ts';
import { jsonError } from './lib/http.ts';
import { LoginRateLimiter } from './lib/login-rate-limiter.ts';
import {
  areProbesEnabled,
  CORE_ROUTE_POLICIES,
  denyByDefaultMiddleware,
  originGuardMiddleware,
  registerPolicyRoute,
  securityHeadersMiddleware,
  type PolicyDeps,
  type RoutePolicy,
} from './middleware/rbac.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerCategoryRoutes } from './routes/categories.ts';
import { registerProbeRoutes } from './routes/probes.ts';
import { registerProductRoutes } from './routes/products.ts';
import { registerSaleRoutes } from './routes/sales.ts';
import { registerScaleConfigRoutes } from './routes/scale-configs.ts';
import { registerShiftRoutes } from './routes/shifts.ts';
import { registerStockRoutes } from './routes/stock.ts';
import { registerStoreRoutes } from './routes/store.ts';
import { registerUserRoutes } from './routes/users.ts';
import type { AppEnv } from './types.ts';

export interface CreateAppOptions {
  db: Database;
  env: AppConfigEnv;
  rateLimiter?: LoginRateLimiter;
}

export function createApp(options: CreateAppOptions): {
  app: Hono<AppEnv>;
  registeredPolicies: Map<string, RoutePolicy>;
} {
  const { db, env } = options;
  const rateLimiter =
    options.rateLimiter ??
    new LoginRateLimiter({
      usernameMaxAttempts: env.LOGIN_USERNAME_MAX_ATTEMPTS,
      ipMaxAttempts: env.LOGIN_IP_MAX_ATTEMPTS,
      windowMs: env.LOGIN_WINDOW_SECONDS * 1000,
      lockoutBaseMs: env.LOGIN_LOCKOUT_BASE_SECONDS * 1000,
      lockoutMaxMs: env.LOGIN_LOCKOUT_MAX_SECONDS * 1000,
    });

  const app = new Hono<AppEnv>();
  const registeredPolicies = new Map<string, RoutePolicy>();
  const deps: PolicyDeps = { db, env, registeredPolicies };

  app.use('/api/*', securityHeadersMiddleware());
  app.use('/api/*', originGuardMiddleware(env));
  app.use('/api/*', denyByDefaultMiddleware(registeredPolicies));

  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/health',
    CORE_ROUTE_POLICIES['GET /api/health']!,
    (c) => c.json({ ok: true }, 200),
  );

  registerAuthRoutes(app, { ...deps, rateLimiter });
  registerUserRoutes(app, deps);
  registerStoreRoutes(app, deps);
  registerCategoryRoutes(app, deps);
  registerProductRoutes(app, deps);
  registerScaleConfigRoutes(app, deps);
  registerStockRoutes(app, deps);
  registerShiftRoutes(app, deps);
  registerSaleRoutes(app, deps);

  if (areProbesEnabled(env.NODE_ENV)) {
    registerProbeRoutes(app, deps);
  }

  app.notFound((c) => jsonError(c, 404, 'NOT_FOUND', 'Route not found'));

  app.onError((err, c) => {
    console.error('Unhandled API error:', err);
    return jsonError(c, 500, 'INTERNAL_ERROR', 'Internal server error');
  });

  return { app, registeredPolicies };
}
