import { and, eq, isNull, users } from '@codro/db';
import { uuidParamSchema } from '@codro/shared';
import type { Hono } from 'hono';
import { jsonError } from '../lib/http.ts';
import {
  PROBE_ROUTE_POLICIES,
  registerPolicyRoute,
  type PolicyDeps,
} from '../middleware/rbac.ts';
import type { AppEnv } from '../types.ts';

export function registerProbeRoutes(app: Hono<AppEnv>, deps: PolicyDeps): void {
  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/probes/manager-only',
    PROBE_ROUTE_POLICIES['GET /api/probes/manager-only']!,
    (c) => {
      const auth = c.get('auth');
      return c.json(
        {
          ok: true,
          scope: 'manager_only',
          storeId: auth.storeId,
          role: auth.role,
        },
        200,
      );
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/probes/users/:userId/summary',
    PROBE_ROUTE_POLICIES['GET /api/probes/users/:userId/summary']!,
    async (c) => {
      const auth = c.get('auth');
      const parsedId = uuidParamSchema.safeParse(c.req.param('userId'));
      if (!parsedId.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid user ID');
      }

      const conditions = [
        eq(users.storeId, auth.storeId),
        eq(users.id, parsedId.data),
        isNull(users.deletedAt),
      ];
      if (auth.role === 'cashier') {
        conditions.push(eq(users.id, auth.userId));
      }

      const rows = await deps.db
        .select({
          id: users.id,
          username: users.username,
          fullName: users.fullName,
          role: users.role,
        })
        .from(users)
        .where(and(...conditions))
        .limit(1);

      const userSummary = rows[0];
      if (!userSummary) {
        return jsonError(c, 404, 'NOT_FOUND', 'Resource not found');
      }

      return c.json({ user: userSummary }, 200);
    },
  );
}
