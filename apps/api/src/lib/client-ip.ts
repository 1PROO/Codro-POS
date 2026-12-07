import { isIP } from 'node:net';

export function normalizeIp(ip: string | undefined): string {
  if (!ip) return 'unknown';
  const trimmed = ip.trim();
  if (trimmed.startsWith('::ffff:')) {
    const v4 = trimmed.slice('::ffff:'.length);
    if (isIP(v4) === 4) {
      return v4;
    }
  }
  return trimmed.length > 0 ? trimmed : 'unknown';
}

export function resolveClientIp(
  remoteAddress: string | undefined,
  xForwardedFor: string | undefined,
  trustedProxyIps: readonly string[],
): string {
  const directIp = normalizeIp(remoteAddress);
  if (trustedProxyIps.length === 0) {
    return directIp;
  }

  const trustedSet = new Set(trustedProxyIps.map((ip) => normalizeIp(ip)));
  if (!trustedSet.has(directIp)) {
    return directIp;
  }

  if (!xForwardedFor) {
    return directIp;
  }

  const candidates = xForwardedFor
    .split(',')
    .map((part) => normalizeIp(part))
    .filter((part) => isIP(part) !== 0);

  for (let i = candidates.length - 1; i >= 0; i--) {
    const candidate = candidates[i];
    if (candidate && !trustedSet.has(candidate)) {
      return candidate;
    }
  }

  return directIp;
}
