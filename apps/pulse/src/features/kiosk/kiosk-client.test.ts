import { afterEach, describe, expect, it, vi } from 'vitest';
import { entryOutcome, kioskPost } from './kiosk-client';

const answer = (status: number, body: unknown) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })),
  );
const post = () => kioskPost('production', { token: 'tablet' });

afterEach(() => vi.unstubAllGlobals());

describe('what an answer means for an entry on the tablet (F-265)', () => {
  it('counts an entry the server took as sent', async () => {
    answer(200, { data: { todayUnits: '4' } });
    expect(entryOutcome(await post())).toBe('sent');
  });

  it.each([
    [429, 'RATE_LIMITED'],
    [500, 'INTERNAL'],
    [503, 'UNAVAILABLE'],
  ])('keeps the entry when the server was busy or failed (%i)', async (status, code) => {
    answer(status, { error: { code, message: 'Not now.' } });
    const result = await post();
    expect(result).toEqual({ ok: false, code, message: 'Not now.', temporary: true });
    expect(entryOutcome(result)).toBe('wait');
  });

  it('keeps the entry when nothing answered, or only a gateway did', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    const offline = await post();
    answer(502, '<html>Bad gateway</html>');
    for (const result of [offline, await post()]) {
      expect(result).toMatchObject({ ok: false, code: 'NETWORK_ERROR' });
      expect(entryOutcome(result)).toBe('wait');
    }
  });

  it('waits for the next unlock once the session ran out, and gives up on a refusal', async () => {
    answer(401, { error: { code: 'UNAUTHENTICATED', message: 'Type your PIN again.' } });
    expect(entryOutcome(await post())).toBe('unlock');
    for (const [status, code] of [
      [400, 'VALIDATION'],
      [403, 'FORBIDDEN'],
      [404, 'NOT_FOUND'],
      [409, 'CONFLICT'],
    ] as const) {
      answer(status, { error: { code, message: 'This month is closed.' } });
      expect(entryOutcome(await post()), code).toBe('refused');
    }
  });
});
