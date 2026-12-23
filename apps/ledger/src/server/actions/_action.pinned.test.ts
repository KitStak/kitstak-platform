/**
 * Pins what Ledger's `runAction` does, step by step, so a move of the plumbing (T-13) cannot change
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
  orgs: [],
};

const revalidatePath = vi.fn<(...args: unknown[]) => void>(() => void steps.push('revalidate'));
const requireActionContext = vi.fn(async () => (steps.push('context'), CONTEXT));
const auditDenied = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('audit'));
const assertPlanAllows = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('plan'));
const requirePermission = vi.fn<(...args: unknown[]) => Promise<void>>(
  async () => void steps.push('permission'),
);
const ensureLedgerSetup = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('setup'));
const kickSync = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('sync'));
const deferred: (() => Promise<unknown>)[] = [];
/** Stands in for the database's "month closed" error, which Ledger maps to a plain sentence. */
const CLOSED = new Error('month_closed:2026-11');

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
vi.mock('next/server', () => ({
  after: (work: () => Promise<unknown>) => (steps.push('after'), deferred.push(work)),
}));
vi.mock('@/server/domain/setup', () => ({
  ensureLedgerSetup: (...args: unknown[]) => ensureLedgerSetup(...args),
}));
vi.mock('@/server/domain/sync-worker', () => ({ kickSync: (...args: unknown[]) => kickSync(...args) }));
vi.mock('@/server/domain/posting', () => ({
  asDomainError: (error: unknown) =>
    error === CLOSED ? new DomainErrorClass('CONFLICT', 'That month is closed.') : error,
}));
vi.mock('@/server/db/scope', () => ({
  withOrg: (orgId: string, work: () => Promise<unknown>) => (steps.push(`scope:${orgId}`), work()),
}));

const { runAction, toActionError } = await import('./_action');
const { DomainError } = await import('@/server/errors');
const DomainErrorClass = DomainError;

const schema = z.object({ name: z.string().min(2, 'Give it a name.') });
const CTX = {
  orgId: CONTEXT.org.id,
  orgSlug: 'acme',
  userId: CONTEXT.user.id,
  userName: 'Ada Lovelace',
  orgRole: 'owner',
  signedInAt: null,
  actorKind: 'user',
};

beforeEach(() => {
  steps.length = 0;
  deferred.length = 0;
  vi.clearAllMocks();
});
afterEach(() => vi.restoreAllMocks());

describe('Ledger runAction', () => {
  it('answers a bad input before it reads the session', async () => {
    const handler = vi.fn();
    const result = await runAction(
      z.object({ name: z.string(), age: z.number() }).strict(),
      { extra: 1 },
      handler,
      {
        permission: 'claim',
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
    expect(steps).toEqual([]);
    expect(handler).not.toHaveBeenCalled();
  });

  it('runs session, plan gate, org scope, permission, first setup, handler, the layout, then queues the sync', async () => {
    const handler = vi.fn(async (data: { name: string }) => (steps.push('handler'), { saved: data.name }));
    const result = await runAction(schema, { name: 'Dock' }, handler, { permission: 'claim' });
    expect(result).toEqual({ ok: true, data: { saved: 'Dock' } });
    expect(steps).toEqual([
      'context',
      'plan',
      `scope:${CONTEXT.org.id}`,
      'permission',
      'setup',
      'handler',
      'revalidate',
      'after',
    ]);
    expect(ensureLedgerSetup).toHaveBeenCalledWith(CONTEXT.org.id);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: true });
    expect(requirePermission).toHaveBeenCalledWith(CTX, 'claim');
    expect(handler).toHaveBeenCalledWith({ name: 'Dock' }, CTX);
    expect(revalidatePath).toHaveBeenCalledWith('/', 'layout');
    expect(auditDenied).not.toHaveBeenCalled();
    expect(kickSync).not.toHaveBeenCalled();
    steps.length = 0;
    await deferred[0]!();
    expect(steps).toEqual([`scope:${CONTEXT.org.id}`, 'sync']);
    expect(kickSync).toHaveBeenCalledWith(CTX);
  });

  it('asks the plan gate for a read when the action is marked read, and skips the layout when told to', async () => {
    await runAction(schema, { name: 'Dock' }, async () => 1, {
      permission: 'claim',
      read: true,
      revalidate: false,
    });
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: false });
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(deferred).toEqual([]);
  });

  it('maps a database error to its plain sentence before it classifies it', async () => {
    const result = await runAction(
      schema,
      { name: 'Dock' },
      async () => {
        throw CLOSED;
      },
      { permission: 'claim' },
    );
    expect(result).toEqual({ ok: false, error: { code: 'CONFLICT', message: 'That month is closed.' } });
    expect(deferred).toEqual([]);
  });

  it('stops at the plan gate with its code and words, without a permission check or an audit row', async () => {
    assertPlanAllows.mockRejectedValueOnce(new DomainError('plan.read_only' as never, 'View only.'));
    const handler = vi.fn();
    const result = await runAction(schema, { name: 'Dock' }, handler, { permission: 'claim' });
    expect(result).toEqual({ ok: false, error: { code: 'plan.read_only', message: 'View only.' } });
    expect(steps).toEqual(['context']);
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('audits a refused permission and a refusal thrown by the handler', async () => {
    requirePermission.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Not yours.'));
    const handler = vi.fn();
    expect(await runAction(schema, { name: 'Dock' }, handler, { permission: 'claim' })).toEqual({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Not yours.' },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(ensureLedgerSetup).not.toHaveBeenCalled();
    expect(auditDenied).toHaveBeenCalledTimes(1);
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);
    expect(revalidatePath).not.toHaveBeenCalled();

    const refused = await runAction(
      schema,
      { name: 'Dock' },
      async () => {
        throw new DomainError('FORBIDDEN', 'Not this one.');
      },
      { permission: 'claim' },
    );
    expect(refused).toEqual({ ok: false, error: { code: 'FORBIDDEN', message: 'Not this one.' } });
    expect(auditDenied).toHaveBeenCalledTimes(2);
  });

  it('does not audit a refusal from the session itself, or any other domain error', async () => {
    requireActionContext.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Sign in first.'));
    expect(await runAction(schema, { name: 'Dock' }, vi.fn(), { permission: 'claim' })).toEqual({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Sign in first.' },
    });
    const conflict = await runAction(
      schema,
      { name: 'Dock' },
      async () => {
        throw new DomainError('CONFLICT', 'Already there.', { name: 'Taken.' });
      },
      { permission: 'claim' },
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
      { permission: 'claim' },
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' },
    });
    expect(logged).toHaveBeenCalledWith('[ledger] action failed', boom);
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
