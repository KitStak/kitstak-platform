/** Request parsing helpers for `withApi`: JSON body (size/type checked), query, params, client IP. */
import type { z } from 'zod';
import {
  BadRequestError,
  type FieldIssue,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
  ValidationError,
} from './errors';

export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

export function zodIssues(error: z.ZodError): FieldIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
    code: issue.code,
  }));
}

export function validate<S extends z.ZodType>(schema: S, input: unknown, where: string): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ValidationError(
      zodIssues(result.error).map((issue) => ({
        ...issue,
        path: issue.path ? `${where}.${issue.path}` : where,
      })),
    );
  }
  return result.data;
}

/** Reads and JSON-parses the body, enforcing content type and size. Empty body → undefined. */
export async function readJsonBody(
  request: Request,
  maxBytes: number = DEFAULT_MAX_BODY_BYTES,
): Promise<unknown> {
  const declaredLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) throw new PayloadTooLargeError(maxBytes);

  const text = await request.text();
  if (text.length === 0) return undefined;
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new PayloadTooLargeError(maxBytes);

  const contentType = request.headers.get('content-type') ?? '';
  if (!/^application\/(.+\+)?json\b/i.test(contentType)) throw new UnsupportedMediaTypeError();

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BadRequestError('Request body is not valid JSON');
  }
}

/** URLSearchParams → plain object; repeated keys become arrays. */
export function searchParamsToObject(params: URLSearchParams): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    out[key] = values.length > 1 ? values : (values[0] ?? '');
  }
  return out;
}

/** The address of the caller. Every app that shows CRM data reads it by this one rule (F-258). */
export { clientIp, trustedProxyHops } from '@kitstak/contracts/network-policy';
