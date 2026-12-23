import { describe, expect, it, vi } from 'vitest';
import { API_ERROR_STATUSES, apiErrorEnvelopeSchema, apiErrorKind } from '@kitstak/contracts/api-error';
import { PORTAL_ERROR_STATUSES, portalError, portalErrorResponse } from './api-error';

const state = vi.hoisted(() => ({ rateAllowed: true }));
vi.mock('@/server/session', () => ({ getSessionFromHeaders: async () => null }));
vi.mock('@/server/db', () => ({ db: {}, getPool: () => ({}) }));
vi.mock('@/server/env', () => ({ env: { CRON_SECRET: 'test-only', DATABASE_URL: 'postgresql://x@y/z' } }));
vi.mock('@/server/search/app-urls', () => ({ appUrls: () => ({}) }));
vi.mock('@kitstak/billing/server', () => ({ enforceRateLimit: async () => state.rateAllowed }));

const json = (path: string, body: unknown = {}) =>
  new Request(`https://portal.kitstak.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('Portal answers API errors in the one contract', () => {
  it('for every status it refuses with', async () => {
    for (const status of PORTAL_ERROR_STATUSES) {
      const response = portalErrorResponse(status);
      expect(response.status).toBe(status);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const body: unknown = await response.json();
      expect(body, String(status)).toEqual({ ok: false, error: portalError(status) });
      expect(apiErrorEnvelopeSchema.safeParse(body).success, String(status)).toBe(true);
      expect(API_ERROR_STATUSES).toContain(status);
      expect(apiErrorKind(status) === 'internal').toBe(status === 500);
    }
  });

  it('keeps a route its own sentence, code and extra keys', async () => {
    const response = portalErrorResponse(503, 'Not yet.', { code: 'link_graph_unavailable', body: { n: 1 } });
    expect(await response.json()).toEqual({
      ok: false,
      n: 1,
      error: { code: 'link_graph_unavailable', message: 'Not yet.' },
    });
  });

  it('through each signed out route', async () => {
    const routes: readonly [string, () => Promise<Response>][] = [
      [
        '/api/search',
        async () => (await import('@/app/api/search/route')).POST(json('/api/search', { q: 'acme' })),
      ],
      [
        '/api/search/recent',
        async () =>
          (await import('@/app/api/search/recent/route')).GET(
            new Request('https://portal.kitstak.test/api/search/recent'),
          ),
      ],
      [
        '/api/search/log',
        async () => (await import('@/app/api/search/log/route')).POST(json('/api/search/log')),
      ],
      [
        '/api/search/history',
        async () => (await import('@/app/api/search/history/route')).POST(json('/api/search/history')),
      ],
      ['/api/ask', async () => (await import('@/app/api/ask/route')).POST(json('/api/ask', { q: 'hours?' }))],
      [
        '/api/ask/feedback',
        async () => (await import('@/app/api/ask/feedback/route')).POST(json('/api/ask/feedback')),
      ],
      [
        '/api/identities/tick',
        async () =>
          (await import('@/app/api/identities/tick/route')).GET(
            new Request('https://portal.kitstak.test/api/identities/tick'),
          ),
      ],
    ];
    for (const [path, call] of routes) {
      const response = await call();
      expect(response.status, path).toBe(401);
      const body = apiErrorEnvelopeSchema.parse(await response.json());
      expect(body, path).toMatchObject({ ok: false, error: { code: 'UNAUTHENTICATED' } });
    }
  });
});
