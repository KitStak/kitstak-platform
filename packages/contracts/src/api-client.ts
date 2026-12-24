/**
 * Browser fetch helper for the /api/v1 JSON envelope, shared by the apps that answer with
 * `{ data }` or `{ error: { code, message, fields? } }` (`./api-error`). Throws ApiClientError with
 * the server's plain-language message so callers can toast it directly. It was copied in
 * `src/lib/api-client.ts` of Pulse, Crew, Ledger and Projects.
 */
import { apiErrorKind, apiErrorRecovery, type ApiErrorKind, type ApiErrorRecovery } from './api-error';

/**
 * The base of every client's error class: this file's `ApiClientError`, the CRM's and the WMS
 * `ApiError`. Each keeps its own codes and extra keys; what a status means is answered here once.
 */
export abstract class ApiStatusError extends Error {
  /** The HTTP status, or 0 when the request never reached the server. */
  abstract readonly status: number;

  /**
   * What kind of failure this is, the same way for every app. A request that never arrived counts
   * as unavailable. A getter, so a spread or a log of the error does not change.
   */
  get kind(): ApiErrorKind {
    return this.status === 0 ? 'unavailable' : apiErrorKind(this.status);
  }

  /** What the person or the client can do next. */
  get recovery(): ApiErrorRecovery {
    return apiErrorRecovery(this.kind);
  }

  /**
   * True when the same request may work a moment later: it never arrived, the app was busy (429) or
   * the app failed (5xx). Narrower than `recovery`: an answer with a status no app sends, such as a
   * 410 from something in between, is not asked again.
   */
  get temporary(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

const MAX_QUERY_RETRIES = 2;

/**
 * The `retry` rule of the query clients of the CRM, Projects, Pulse, Crew and Ledger: twice, and only
 * for a failure that can pass. An error that is not an answer of the API is tried again too.
 */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_QUERY_RETRIES) return false;
  return error instanceof ApiStatusError ? error.temporary : true;
}

export class ApiClientError extends ApiStatusError {
  readonly code: string;
  readonly status: number;
  readonly fields?: Readonly<Record<string, string>>;

  constructor(code: string, message: string, status: number, fields?: Record<string, string>) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.status = status;
    this.fields = fields;
  }
}

export async function apiGet<T>(path: string, init?: RequestInit): Promise<T> {
  return apiRequest<T>(path, { ...init, method: 'GET' });
}

/** A list answer with its paging facts: `{ data, meta }`. `meta` is null for a route that sends none. */
export async function apiGetPage<T, M = Record<string, unknown>>(
  path: string,
  init?: RequestInit,
): Promise<{ data: T; meta: M | null }> {
  const payload = await apiEnvelope<T>(path, { ...init, method: 'GET' });
  return { data: payload.data as T, meta: (payload.meta as M | undefined) ?? null };
}

export async function apiPost<T>(path: string, body: unknown, init?: RequestInit): Promise<T> {
  return apiRequest<T>(path, {
    ...init,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    body: JSON.stringify(body),
  });
}

async function apiRequest<T>(path: string, init: RequestInit): Promise<T> {
  return (await apiEnvelope<T>(path, init)).data as T;
}

interface Envelope<T> {
  data?: T;
  meta?: unknown;
  error?: { code: string; message: string; fields?: Record<string, string> };
}

async function apiEnvelope<T>(path: string, init: RequestInit): Promise<Envelope<T>> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...init });
  } catch {
    throw new ApiClientError(
      'NETWORK_ERROR',
      'We couldn’t reach KitStak. Check your connection and try again.',
      0,
    );
  }
  let payload: Envelope<T> | null = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok || !payload || payload.error) {
    const error = payload?.error;
    throw new ApiClientError(
      error?.code ?? 'INTERNAL',
      error?.message ?? 'Something went wrong. Please try again.',
      response.status,
      error?.fields,
    );
  }
  return payload;
}

/** Builds `/api/v1/...?a=1` skipping undefined/null params. */
export function apiPath(
  path: string,
  params?: Record<string, string | number | boolean | null | undefined>,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined || value === null) continue;
    query.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
  }
  const qs = query.toString();
  return `/api/v1/${path.replace(/^\/+/, '')}${qs ? `?${qs}` : ''}`;
}
