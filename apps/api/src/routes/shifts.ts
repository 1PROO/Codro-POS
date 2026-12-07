import {
  and,
  eq,
  isNull,
  posTerminals,
  shifts,
  type ShiftRow,
} from '@codro/db';
import {
  bigintToSafeInt,
  openShiftRequestSchema,
  safeIntToBigInt,
  type GetCurrentShiftResponse,
  type OpenShiftResponse,
  type ShiftDto,
} from '@codro/shared';
import type { Hono } from 'hono';
import { writeAuditLog } from '../lib/audit.ts';
import { resolveClientIp } from '../lib/client-ip.ts';
import { jsonError, parseJsonBody } from '../lib/http.ts';
import {
  CORE_ROUTE_POLICIES,
  registerPolicyRoute,
  type PolicyDeps,
} from '../middleware/rbac.ts';
import type { AppEnv } from '../types.ts';

function toShiftDto(row: ShiftRow): ShiftDto {
  return {
    id: row.id,
    storeId: row.storeId,
    terminalId: row.terminalId,
    cashierId: row.cashierId,
    status: row.status,
    openedAt: row.openedAt.toISOString(),
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
    openingCashPiastres: bigintToSafeInt(row.openingCashPiastres),
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
  };
}

function isShiftOpenUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const rec = error as {
    code?: unknown;
    constraint?: unknown;
    cause?: unknown;
  };
  if (rec.code === '23505') {
    return (
      rec.constraint === undefined ||
      rec.constraint === 'shifts_store_cashier_open_idx'
    );
  }
  if (typeof rec.cause === 'object' && rec.cause !== null) {
    const cause = rec.cause as { code?: unknown; constraint?: unknown };
    if (cause.code === '23505') {
      return (
        cause.constraint === undefined ||
        cause.constraint === 'shifts_store_cashier_open_idx'
      );
    }
  }
  return false;
}

/**
 * Registers Phase 4 minimal shift endpoints (`POST /api/shifts/open`, `GET /api/shifts/current`).
 */
export function registerShiftRoutes(app: Hono<AppEnv>, deps: PolicyDeps): void {
  registerPolicyRoute(
    app,
    deps,
    'POST',
    '/api/shifts/open',
    CORE_ROUTE_POLICIES['POST /api/shifts/open']!,
    async (c) => {
      const auth = c.get('auth');
      const bodyParsed = await parseJsonBody(c, openShiftRequestSchema);
      if (!bodyParsed.ok) return bodyParsed.response;
      const body = bodyParsed.data;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      try {
        const result = await deps.db.transaction(async (tx) => {
          if (body.terminalId !== undefined) {
            const [terminal] = await tx
              .select({ id: posTerminals.id })
              .from(posTerminals)
              .where(
                and(
                  eq(posTerminals.storeId, auth.storeId),
                  eq(posTerminals.id, body.terminalId),
                  eq(posTerminals.isActive, true),
                  isNull(posTerminals.deletedAt),
                ),
              )
              .limit(1);

            if (!terminal) {
              return {
                kind: 'error' as const,
                response: jsonError(
                  c,
                  404,
                  'NOT_FOUND',
                  'POS terminal not found or inactive',
                ),
              };
            }
          }

          const [existingOpen] = await tx
            .select({ id: shifts.id })
            .from(shifts)
            .where(
              and(
                eq(shifts.storeId, auth.storeId),
                eq(shifts.cashierId, auth.userId),
                eq(shifts.status, 'open'),
              ),
            )
            .limit(1);

          if (existingOpen) {
            return {
              kind: 'error' as const,
              response: jsonError(
                c,
                409,
                'SHIFT_ALREADY_OPEN',
                'Cashier already has an open shift',
              ),
            };
          }

          const openingCashPiastres = safeIntToBigInt(body.openingCashPiastres);

          const [inserted] = await tx
            .insert(shifts)
            .values({
              storeId: auth.storeId,
              terminalId: body.terminalId ?? null,
              cashierId: auth.userId,
              status: 'open',
              openingCashPiastres,
            })
            .returning();

          if (!inserted) {
            throw new Error('Shift insert returned no row');
          }

          await writeAuditLog(tx, {
            storeId: auth.storeId,
            actorId: auth.userId,
            action: 'shift.opened',
            entityType: 'shift',
            entityId: inserted.id,
            metadata: {
              shiftId: inserted.id,
              terminalId: inserted.terminalId,
              openingCashPiastres: body.openingCashPiastres,
            },
            ipAddress: clientIp,
          });

          return {
            kind: 'ok' as const,
            payload: {
              shift: toShiftDto(inserted),
            } satisfies OpenShiftResponse,
          };
        });

        if (result.kind === 'error') {
          return result.response;
        }

        return c.json(result.payload, 201);
      } catch (err) {
        if (isShiftOpenUniqueViolation(err)) {
          return jsonError(
            c,
            409,
            'SHIFT_ALREADY_OPEN',
            'Cashier already has an open shift',
          );
        }
        throw err;
      }
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/shifts/current',
    CORE_ROUTE_POLICIES['GET /api/shifts/current']!,
    async (c) => {
      const auth = c.get('auth');

      const [openShift] = await deps.db
        .select()
        .from(shifts)
        .where(
          and(
            eq(shifts.storeId, auth.storeId),
            eq(shifts.cashierId, auth.userId),
            eq(shifts.status, 'open'),
          ),
        )
        .limit(1);

      return c.json(
        {
          shift: openShift ? toShiftDto(openShift) : null,
        } satisfies GetCurrentShiftResponse,
        200,
      );
    },
  );
}
