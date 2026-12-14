/**
 * A session store that cannot answer is NOT a sign out (logout bug, 2026-12-04).
 *
 * In production a transient database failure (a stalled pool, a garbled pooler reply) made
 * Better Auth's getSession throw INTERNAL_SERVER_ERROR. resolveSession turned that into
 * `unauthenticated`, so the API answered 401, the client's /api/me re-check also got 401 and
 * the browser went to the sign in page while the session was still valid.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APIError } from 'better-auth/api';
import type { AppDb } from '@/server/api/db';

const getSession = vi.fn();
vi.mock('@/server/auth/auth', () => ({ getWmsAuth: async () => ({ api: { getSession } }) }));
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => ({}) as AppDb;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

const { resolveSession, SessionUnavailableError } = await import('@/server/auth/session-store');

const db = {} as AppDb;
const headers = new Headers({ cookie: 'kitstak.session_token=abc.sig' });

describe('resolveSession when the session store cannot answer', () => {
  afterEach(() => getSession.mockReset());

  it('throws SessionUnavailableError when getSession fails with a server error', async () => {
    getSession.mockRejectedValue(new APIError('INTERNAL_SERVER_ERROR', { message: 'Failed to get session' }));
    await expect(resolveSession(db, headers)).rejects.toBeInstanceOf(SessionUnavailableError);
  });

  it('throws SessionUnavailableError when getSession fails with a plain database error', async () => {
    getSession.mockRejectedValue(new Error('write CONNECTION_DESTROYED'));
    await expect(resolveSession(db, headers)).rejects.toBeInstanceOf(SessionUnavailableError);
  });

  it('does not turn a rate limited session lookup into a sign out', async () => {
    getSession.mockRejectedValue(new APIError('TOO_MANY_REQUESTS', { message: 'Try again' }));
    await expect(resolveSession(db, headers)).rejects.toBeInstanceOf(SessionUnavailableError);
  });

  it('still answers unauthenticated when Better Auth rejects the session', async () => {
    getSession.mockRejectedValue(new APIError('UNAUTHORIZED', { message: 'Failed to get session' }));
    expect(await resolveSession(db, headers)).toEqual({ ok: false, reason: 'unauthenticated' });
    expect(getSession).toHaveBeenCalledTimes(1);
  });

  it('fails closed on a database outage during confirmation', async () => {
    getSession.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('database unavailable'));
    await expect(resolveSession(db, headers)).rejects.toBeInstanceOf(SessionUnavailableError);
    expect(getSession).toHaveBeenLastCalledWith({
      headers,
      query: { disableCookieCache: true, disableRefresh: true },
    });
  });

  it('does not repeat anonymous reads', async () => {
    getSession.mockResolvedValue(null);
    expect((await resolveSession(db, new Headers())).ok).toBe(false);
    expect(getSession).toHaveBeenCalledTimes(1);
  });

  it('still answers unauthenticated when there is no session', async () => {
    getSession.mockResolvedValue(null);
    expect(await resolveSession(db, headers)).toEqual({ ok: false, reason: 'unauthenticated' });
    expect(getSession).toHaveBeenCalledTimes(2);
  });
});
