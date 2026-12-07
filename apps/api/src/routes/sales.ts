import {
  createSaleRequestSchema,
  listSalesQuerySchema,
  uuidParamSchema,
} from '@codro/shared';
import type { Hono } from 'hono';
import { jsonError, parseJsonBody } from '../lib/http.ts';
import {
  createSale,
  getSaleForAuth,
  listSalesForAuth,
} from '../lib/sale-service.ts';
import {
  CORE_ROUTE_POLICIES,
  registerPolicyRoute,
  type PolicyDeps,
} from '../middleware/rbac.ts';
import type { AppEnv } from '../types.ts';

/**
 * Registers Phase 4 sale checkout and sale read routes.
 */
export function registerSaleRoutes(app: Hono<AppEnv>, deps: PolicyDeps): void {
  registerPolicyRoute(
    app,
    deps,
    'POST',
    '/api/sales',
    CORE_ROUTE_POLICIES['POST /api/sales']!,
    async (c) => {
      const auth = c.get('auth');
      const bodyParsed = await parseJsonBody(c, createSaleRequestSchema);
      if (!bodyParsed.ok) return bodyParsed.response;

      const result = await createSale({
        db: deps.db,
        auth,
        body: bodyParsed.data,
      });

      if (result.kind === 'error') {
        return jsonError(
          c,
          result.status,
          result.code,
          result.message,
          result.details,
        );
      }

      return c.json(result.payload, result.status);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/sales',
    CORE_ROUTE_POLICIES['GET /api/sales']!,
    async (c) => {
      const auth = c.get('auth');
      const queryParsed = listSalesQuerySchema.safeParse(c.req.query());
      if (!queryParsed.success) {
        return jsonError(
          c,
          400,
          'VALIDATION_ERROR',
          'Invalid query parameters',
          queryParsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            code: issue.code,
            message: issue.message,
          })),
        );
      }

      const saleDtos = await listSalesForAuth(deps.db, auth, queryParsed.data);
      return c.json({ sales: saleDtos }, 200);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/sales/:id',
    CORE_ROUTE_POLICIES['GET /api/sales/:id']!,
    async (c) => {
      const auth = c.get('auth');
      const idParsed = uuidParamSchema.safeParse(c.req.param('id'));
      if (!idParsed.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid sale ID');
      }

      const saleDto = await getSaleForAuth(deps.db, auth, idParsed.data);
      if (!saleDto) {
        return jsonError(c, 404, 'SALE_NOT_FOUND', 'Sale not found');
      }

      return c.json({ sale: saleDto }, 200);
    },
  );
}
