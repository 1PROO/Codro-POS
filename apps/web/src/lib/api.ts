import type {
  ApiErrorCode,
  ApiErrorResponse,
  CreateUserRequest,
  LoginRequest,
  MeResponse,
  SafeUser,
  UpdateUserRequest,
} from '@codro/shared';
import { ar } from '../i18n/ar.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode | 'UNKNOWN';
  readonly retryAfterSeconds: number | undefined;

  constructor(
    status: number,
    code: ApiErrorCode | 'UNKNOWN',
    message: string,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function formatApiErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const base =
      err.code !== 'UNKNOWN' && err.code in ar.errors
        ? ar.errors[err.code]
        : ar.errors.INTERNAL_ERROR;
    if (err.retryAfterSeconds !== undefined) {
      return `${base} (${ar.errors.retryAfterPrefix} ${err.retryAfterSeconds})`;
    }
    return base;
  }
  return ar.errors.network;
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });

  if (!response.ok) {
    let code: ApiErrorCode | 'UNKNOWN' = 'UNKNOWN';
    let message = `HTTP ${response.status}`;
    let retryAfterSeconds: number | undefined;

    const retryHeader = response.headers.get('retry-after');
    if (retryHeader) {
      const parsedRetry = Number(retryHeader);
      if (Number.isFinite(parsedRetry) && parsedRetry > 0) {
        retryAfterSeconds = parsedRetry;
      }
    }

    try {
      const errBody = (await response.json()) as Partial<ApiErrorResponse>;
      if (errBody.error?.code) {
        code = errBody.error.code;
        message = errBody.error.message ?? message;
      }
      if (
        retryAfterSeconds === undefined &&
        typeof errBody.error?.details === 'object' &&
        errBody.error.details !== null
      ) {
        const d = errBody.error.details as { retryAfterSeconds?: unknown };
        if (typeof d.retryAfterSeconds === 'number') {
          retryAfterSeconds = d.retryAfterSeconds;
        }
      }
    } catch {
      // Ignore non-JSON error body
    }

    throw new ApiError(response.status, code, message, retryAfterSeconds);
  }

  return (await response.json()) as T;
}

export function fetchMe(): Promise<MeResponse> {
  return requestJson<MeResponse>('/api/me');
}

export function login(payload: LoginRequest): Promise<MeResponse> {
  return requestJson<MeResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function logout(): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>('/api/auth/logout', {
    method: 'POST',
  });
}

export function listUsers(): Promise<{ users: SafeUser[] }> {
  return requestJson<{ users: SafeUser[] }>('/api/users');
}

export function createUser(
  payload: CreateUserRequest,
): Promise<{ user: SafeUser }> {
  return requestJson<{ user: SafeUser }>('/api/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateUser(
  id: string,
  payload: UpdateUserRequest,
): Promise<{ user: SafeUser }> {
  return requestJson<{ user: SafeUser }>(`/api/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}
