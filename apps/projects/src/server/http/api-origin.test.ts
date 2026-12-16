import { beforeEach, describe, expect, it, vi } from 'vitest';

const PORTAL = 'https://portal.kitstak.test';
const session = vi.hoisted(() => ({ getApiContext: vi.fn(async () => null) }));
vi.mock('@/server/session', () => session);
vi.mock('@/server/env', () => ({ trustedOrigins: () => [PORTAL] }));

import { apiRoute, corsPreflight } from './api';

const route = { params: Promise.resolve({}) };
const write = (headers: Record<string, string>) =>
  new Request('https://projects.kitstak.test/api/v1/things', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: '{}',
  });

beforeEach(() => session.getApiContext.mockClear());

describe('the API wrapper uses the shared origin guard', () => {
  it('refuses a cross-site write before it reads the session', async () => {
    const handler = vi.fn();
    const crossSite: Record<string, string>[] = [
      { origin: 'https://evil.test' },
      { 'sec-fetch-site': 'cross-site' },
    ];
    for (const headers of crossSite) {
      const response = await apiRoute(handler, { permission: 'core.org.read' })(write(headers), route);
      expect(response.status).toBe(403);
      expect((await response.json()).error.code).toBe('FORBIDDEN');
    }
    expect(handler).not.toHaveBeenCalled();
    expect(session.getApiContext).not.toHaveBeenCalled();
  });

  it('lets a trusted sibling write on to the session check', async () => {
    const response = await apiRoute(vi.fn(), { permission: 'core.org.read' })(
      write({ origin: PORTAL }),
      route,
    );
    expect(response.status).toBe(401);
    expect(session.getApiContext).toHaveBeenCalledOnce();
  });

  it('answers a preflight from a trusted sibling only', async () => {
    const preflight = (origin: string) =>
      corsPreflight()(
        new Request('https://projects.kitstak.test/api/v1/things', {
          method: 'OPTIONS',
          headers: { origin },
        }),
      );
    expect((await preflight(PORTAL)).headers.get('access-control-allow-origin')).toBe(PORTAL);
    expect((await preflight('https://evil.test')).headers.get('access-control-allow-origin')).toBeNull();
  });
});
