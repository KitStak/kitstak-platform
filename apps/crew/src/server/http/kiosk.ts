/**
 * Plumbing for the kiosk endpoints (docs/crew/SPEC.md 6.2, 8.8). Public (no session): the device
 * link token in `Authorization: Kiosk <token>` is the key. Same origin only, JSON only, rate limited
 * per device, never cached, never indexed, and never any pay or private field.
 */
import 'server-only';
import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { DomainError } from '@/server/errors';
import { errorResponse, readJson } from '@/server/http/api';
import { isAllowedOrigin } from '@kitstak/auth/request-guards';

export const KIOSK_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex',
} as const;

const windows = new Map<string, { start: number; count: number }>();

/** A small fixed window limiter kept in memory: enough to slow a guessing script on one server. */
export function rateLimit(key: string, limit: number, windowMs = 60_000): void {
  const now = Date.now();
  const current = windows.get(key);
  if (!current || now - current.start > windowMs) {
    windows.set(key, { start: now, count: 1 });
    if (windows.size > 5000) for (const [k, v] of windows) if (now - v.start > windowMs) windows.delete(k);
    return;
  }
  current.count += 1;
  if (current.count > limit)
    throw new DomainError('RATE_LIMITED', 'Too many tries. Wait a minute and try again.');
}

export function kioskTokenOf(request: Request): string {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Kiosk\s+([A-Za-z0-9_-]{20,100})$/.exec(header.trim());
  if (!match) throw new DomainError('NOT_FOUND', 'This link is not active.');
  return match[1]!;
}

export function kioskRoute<S extends z.ZodType, T>(
  schema: S,
  options: { readonly permission: 'crew.self.clock'; readonly limit: number },
  handler: (token: string, data: z.output<S>) => Promise<T>,
) {
  return async (request: Request): Promise<NextResponse> => {
    try {
      if (options.permission !== 'crew.self.clock')
        return NextResponse.json({ error: { code: 'FORBIDDEN' } }, { status: 403 });
      // A kiosk page is served by this app: no trusted sibling may call it.
      if (!isAllowedOrigin(request))
        throw new DomainError('FORBIDDEN', 'This request came from a site that is not allowed.');
      if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json'))
        throw new DomainError('VALIDATION', 'Send JSON.');
      const token = kioskTokenOf(request);
      rateLimit(`${new URL(request.url).pathname}:${token.slice(0, 16)}`, options.limit);
      const parsed = schema.safeParse(await readJson(request));
      if (!parsed.success) {
        const fields: Record<string, string> = {};
        for (const issue of parsed.error.issues) fields[issue.path.join('.') || 'form'] ??= issue.message;
        throw new DomainError('VALIDATION', 'Some answers need another look.', fields);
      }
      return NextResponse.json(
        { data: (await handler(token, parsed.data)) ?? null },
        { headers: KIOSK_HEADERS },
      );
    } catch (error) {
      const response = errorResponse(error);
      for (const [key, value] of Object.entries(KIOSK_HEADERS)) response.headers.set(key, value);
      return response;
    }
  };
}
