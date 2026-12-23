/**
 * Pins what Projects's `runAction` does, step by step, so a move of the plumbing (T-13) cannot change
 * the order of the checks, the words of a failure or what is audited without a failing test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const steps: string[] = [];
const CONTEXT = {
  session: null,
  user: { id: '00000000-0000-4000-8000-000000000001', name: 'Ada Lovelace', email: 'ada@example.com' },
  org: { id: '00000000-0000-4000-8000-000000000002', slug: 'acme', name: 'Acme' },
  orgRole: 'owner',
  coreAssignments: [{ app: 'core', role: 'core.owner', permissions: ['core.org.read'] }],
  orgs: [],
};

const revalidatePath = vi.fn<(...args: unknown[]) => void>(() => void steps.push('revalidate'));
const requireActionContext = vi.fn(async () => (steps.push('context'), CONTEXT));
const auditDenied = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('audit'));
const assertPlanAllows = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('plan'));
const requirePermission = vi.fn<(...args: unknown[]) => Promise<void>>(
  async () => void steps.push('permission'),
);

vi.mock('next/cache', () => ({ revalidatePath: (...args: unknown[]) => revalidatePath(...args) }));
vi.mock('@/server/session', () => ({
  requireActionContext: () => requireActionContext(),
  auditDenied: (...args: unknown[]) => auditDenied(...args),
}));
vi.mock('@/server/plan-gate', () => ({
  assertPlanAllows: (...args: unknown[]) => assertPlanAllows(...args),
}));
vi.mock('@/server/request-permission', () => ({
  requirePermission: (...args: unknown[]) => requirePermission(...args),
}));
vi.mock('@kitstak/db/request-pool', () => ({
  runRequest:
    <R>(work: () => R) =>
    (): R => (steps.push('request'), work()),
}));

const { runAction, runPublicAction, SLOW_ACTION_MS, toActionError } = await import('./_action');
const { DomainError } = await import('@/server/errors');

const schema = z.object({ name: z.string().min(2, 'Give it a name.') });
const CTX = {
  orgId: CONTEXT.org.id,
  orgSlug: 'acme',
  userId: CONTEXT.user.id,
  userName: 'Ada Lovelace',
  orgRole: 'owner',
  coreAssignments: CONTEXT.coreAssignments,
  actorKind: 'user',
  signedInAt: null,
};

beforeEach(() => {
  steps.length = 0;
  vi.clearAllMocks();
});
afterEach(() => vi.restoreAllMocks());

describe('Projects runAction', () => {
  it('answers a bad input before it reads the session', async () => {
    const handler = vi.fn();
    const result = await runAction(
      z.object({ name: z.string(), age: z.number() }).strict(),
      { extra: 1 },
      handler,
      {
        permission: 'task:update',
      },
    );
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION',
        message: 'Some fields need another look.',
        fields: {
          name: 'Invalid input: expected string, received undefined',
          age: 'Invalid input: expected number, received undefined',
          form: 'Unrecognized key: "extra"',
        },
      },
    });
    expect(steps).toEqual(['request']);
    expect(handler).not.toHaveBeenCalled();
  });

  it('runs request scope, session, plan gate, permission, handler, then revalidates the layout', async () => {
    const handler = vi.fn(async (data: { name: string }) => (steps.push('handler'), { saved: data.name }));
    const result = await runAction(schema, { name: 'Dock' }, handler, { permission: 'task:update' });
    expect(result).toEqual({ ok: true, data: { saved: 'Dock' } });
    expect(steps).toEqual(['request', 'context', 'plan', 'permission', 'handler', 'revalidate']);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org.id, { write: true });
    expect(requirePermission).toHaveBeenCalledWith(CTX, 'task:update', { name: 'Dock' });
    expect(handler).toHaveBeenCalledWith({ name: 'Dock' }, CTX);
    expect(revalidatePath).toHaveBeenCalledWith('/', 'layout');
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('asks the plan gate for a read when the action is marked read, and skips the layout when told to', async () => {
    await runAction(schema, { name: 'Dock' }, async () => 1, {
      permission: 'task:update',
      read: true,
      revalidate: false,
    });
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org.id, { write: false });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('stops at the plan gate with its code and words, without a permission check or an audit row', async () => {
    assertPlanAllows.mockRejectedValueOnce(new DomainError('plan.read_only' as never, 'View only.'));
    const handler = vi.fn();
    const result = await runAction(schema, { name: 'Dock' }, handler, { permission: 'task:update' });
    expect(result).toEqual({ ok: false, error: { code: 'plan.read_only', message: 'View only.' } });
    expect(steps).toEqual(['request', 'context']);
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('audits a refused permission and a refusal thrown by the handler', async () => {
    requirePermission.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Not yours.'));
    const handler = vi.fn();
    expect(await runAction(schema, { name: 'Dock' }, handler, { permission: 'task:update' })).toEqual({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Not yours.' },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).toHaveBeenCalledTimes(1);
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);
    expect(revalidatePath).not.toHaveBeenCalled();

    const refused = await runAction(
      schema,
      { name: 'Dock' },
      async () => {
        throw new DomainError('FORBIDDEN', 'Not this one.');
      },
      { permission: 'task:update' },
    );
    expect(refused).toEqual({ ok: false, error: { code: 'FORBIDDEN', message: 'Not this one.' } });
    expect(auditDenied).toHaveBeenCalledTimes(2);
  });

  it('does not audit a refusal from the session itself, or any other domain error', async () => {
    requireActionContext.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Sign in first.'));
    expect(await runAction(schema, { name: 'Dock' }, vi.fn(), { permission: 'task:update' })).toEqual({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Sign in first.' },
    });
    const conflict = await runAction(
      schema,
      { name: 'Dock' },
      async () => {
        throw new DomainError('CONFLICT', 'Already there.', { name: 'Taken.' });
      },
      { permission: 'task:update' },
    );
    expect(conflict).toEqual({
      ok: false,
      error: { code: 'CONFLICT', message: 'Already there.', fields: { name: 'Taken.' } },
    });
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('hides an unknown error behind the fixed sentence and logs it with the app tag', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const boom = new Error('connection reset');
    const result = await runAction(
      schema,
      { name: 'Dock' },
      async () => {
        throw boom;
      },
      { permission: 'task:update' },
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' },
    });
    expect(logged).toHaveBeenCalledWith('[projects] action failed', boom);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('turns a zod error thrown deeper down into the same validation failure, first message per field', () => {
    const parsed = z
      .object({ a: z.object({ b: z.string().min(3, 'Too short.').regex(/^x/, 'Start with x.') }) })
      .safeParse({ a: { b: 'no' } });
    expect(toActionError(parsed.error)).toEqual({
      code: 'VALIDATION',
      message: 'Some fields need another look.',
      fields: { 'a.b': 'Too short.' },
    });
  });
});

describe('Projects runPublicAction', () => {
  it('validates with its own sentence, runs the handler with no session, and maps errors the same way', async () => {
    const handler = vi.fn(async (data: { name: string }) => ({ saved: data.name }));
    expect(await runPublicAction(schema, { name: 'D' }, handler, { permission: 'public-form' })).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION',
        message: 'Some answers need another look.',
        fields: { name: 'Give it a name.' },
      },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(await runPublicAction(schema, { name: 'Dock' }, handler, { permission: 'public-form' })).toEqual({
      ok: true,
      data: { saved: 'Dock' },
    });
    expect(steps).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
    const refused = await runPublicAction(
      schema,
      { name: 'Dock' },
      async () => {
        throw new DomainError('NOT_FOUND', 'That link has ended.');
      },
      { permission: 'public-form' },
    );
    expect(refused).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'That link has ended.' } });
  });

  it('refuses a call that does not name the public permission', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const handler = vi.fn();
    const result = await runPublicAction(schema, { name: 'Dock' }, handler, {
      permission: 'task:update' as 'public-form',
    });
    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith('[projects] action failed', expect.any(Error));
  });
});

describe('Projects slow save log', () => {
  it('logs the name, the time and the outcome of a save slower than the limit, and nothing for a fast one', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await runAction(schema, { name: 'Dock' }, async () => 1, { permission: 'task:update', name: 'fast' });
    expect(info).not.toHaveBeenCalled();

    const clock = vi.spyOn(performance, 'now');
    clock.mockReturnValueOnce(0).mockReturnValueOnce(SLOW_ACTION_MS + 250.4);
    await runAction(schema, { name: 'Dock' }, async () => 1, {
      permission: 'task:update',
      name: 'updateTask',
    });
    expect(info).toHaveBeenCalledWith('[projects] slow action', {
      action: 'updateTask',
      ms: SLOW_ACTION_MS + 250,
      ok: true,
    });

    clock.mockReturnValueOnce(0).mockReturnValueOnce(SLOW_ACTION_MS + 1);
    await runAction(schema, { name: 'D' }, async () => 1, { permission: 'task:update' });
    expect(info).toHaveBeenLastCalledWith('[projects] slow action', {
      action: 'unnamed',
      ms: SLOW_ACTION_MS + 1,
      ok: false,
    });
  });
});
