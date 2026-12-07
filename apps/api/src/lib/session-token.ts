import crypto from 'node:crypto';
import type { AppConfigEnv } from '../config/env.ts';

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function parseCookieHeader(
  cookieHeader: string | undefined,
  cookieName: string,
): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) continue;
    const name = pair.slice(0, eqIndex).trim();
    if (name === cookieName) {
      const value = pair.slice(eqIndex + 1).trim();
      return value.length > 0 ? decodeURIComponent(value) : null;
    }
  }
  return null;
}

export function buildSessionCookie(
  rawToken: string,
  env: Pick<
    AppConfigEnv,
    | 'SESSION_COOKIE_NAME'
    | 'SESSION_COOKIE_SECURE'
    | 'SESSION_COOKIE_SAME_SITE'
    | 'SESSION_TTL_HOURS'
  >,
): string {
  const maxAgeSeconds = env.SESSION_TTL_HOURS * 3600;
  const parts = [
    `${env.SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${env.SESSION_COOKIE_SAME_SITE}`,
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (env.SESSION_COOKIE_SECURE) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearSessionCookie(
  env: Pick<
    AppConfigEnv,
    'SESSION_COOKIE_NAME' | 'SESSION_COOKIE_SECURE' | 'SESSION_COOKIE_SAME_SITE'
  >,
): string {
  const parts = [
    `${env.SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    `SameSite=${env.SESSION_COOKIE_SAME_SITE}`,
    'Max-Age=0',
  ];
  if (env.SESSION_COOKIE_SECURE) {
    parts.push('Secure');
  }
  return parts.join('; ');
}
