import { expect, it } from 'vitest';
import { sessionCookies } from './session-cookies';
it('denies cookie propagation on missed WMS reads only', () => {
  const accepts = (path: string, session: unknown, enabled = true) => {
    const plugin = sessionCookies(enabled);
    expect(plugin.id).toBe('next-cookies');
    const { matcher } = plugin.hooks.after[0]!;
    return matcher({ path, context: { session } } as Parameters<typeof matcher>[0]);
  };
  expect(accepts('/get-session', null)).toBe(false);
  expect(accepts('/get-session', undefined)).toBe(false);
  expect(accepts('/get-session', {})).toBe(true);
  expect(accepts('/sign-out', null)).toBe(true);
  expect(accepts('/sign-in/email', null)).toBe(true);
  expect(accepts('/get-session', null, false)).toBe(true);
});
