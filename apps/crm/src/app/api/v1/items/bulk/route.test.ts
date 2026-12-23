// AZ-21. The delete action of the bulk route reads the request's effective permissions (role grants, Core
// assignments and token scopes together), not the role list.
import { expect, it, vi } from 'vitest';

vi.mock('@/server/api', () => ({ withApi: (_options: unknown, handler: unknown) => handler }));
vi.mock('@/server/services/items-bulk', () => ({ bulkItems: vi.fn(() => 'done') }));
vi.mock('../../_lib/route-helpers', () => ({ svc: (ctx: unknown) => ctx }));

const { POST } = await import('./route');
const { ForbiddenError } = await import('@/server/http/errors');
const call = POST as unknown as (ctx: unknown) => unknown;
const ctx = (action: string, permissions: string[]) => ({
  body: { action },
  // An owner by role whose effective permissions were narrowed (a Core custom role, or a token).
  org: { roles: ['owner'], permissions },
});

it('refuses a bulk delete when the effective permissions lack item:delete, whatever the role list says', () => {
  expect(() => call(ctx('delete', ['item:write']))).toThrow(ForbiddenError);
});

it('allows a bulk delete with item:delete, and other actions with item:write alone', () => {
  expect(call(ctx('delete', ['item:write', 'item:delete']))).toBe('done');
  expect(call(ctx('archive', ['item:write']))).toBe('done');
});
