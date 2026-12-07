import { isIP } from 'node:net';
import { z } from 'zod';

const strictBoolString = (defaultVal: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(defaultVal)
    .transform((v) => v === 'true');

const trustedProxyListSchema = z
  .string()
  .default('')
  .transform((raw, ctx) => {
    const items = raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    for (const ip of items) {
      if (isIP(ip) === 0) {
        ctx.addIssue({
          code: 'custom',
          message: `Invalid IP address in TRUSTED_PROXY_IPS: "${ip}"`,
        });
        return z.NEVER;
      }
    }
    return items as readonly string[];
  });

export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL is required')
    .refine(
      (url) => url.startsWith('postgres://') || url.startsWith('postgresql://'),
      'DATABASE_URL must start with postgres:// or postgresql://',
    ),
  API_HOST: z.string().trim().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  CORS_ORIGIN: z.url().default('http://localhost:5173'),
  SESSION_COOKIE_NAME: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{3,64}$/)
    .default('codro_session'),
  SESSION_COOKIE_SECURE: strictBoolString('true'),
  SESSION_COOKIE_SAME_SITE: z.enum(['Lax', 'Strict']).default('Lax'),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(12),
  TRUSTED_PROXY_IPS: trustedProxyListSchema,
  LOGIN_USERNAME_MAX_ATTEMPTS: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(5),
  LOGIN_IP_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(500).default(15),
  LOGIN_WINDOW_SECONDS: z.coerce.number().int().min(10).max(86400).default(900),
  LOGIN_LOCKOUT_BASE_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3600)
    .default(60),
  LOGIN_LOCKOUT_MAX_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .max(86400)
    .default(900),
});

export type AppConfigEnv = z.infer<typeof envSchema>;

export function parseEnv(
  rawEnv: Record<string, string | undefined>,
): AppConfigEnv {
  return envSchema.parse(rawEnv);
}
