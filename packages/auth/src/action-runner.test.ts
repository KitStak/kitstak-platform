import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACTION_INTERNAL_MESSAGE,
  ACTION_VALIDATION_MESSAGE,
  PUBLIC_ACTION_VALIDATION_MESSAGE,
  createActionRunner,
  createToActionError,
  validationFields,
  type ActionSchema,
  type ValidationIssues,
} from './action-runner';

type Code = 'FORBIDDEN' | 'CONFLICT' | 'VALIDATION' | 'INTERNAL';
class Refusal extends Error {
  constructor(
    readonly code: Code,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
}
class Invalid extends Error implements ValidationIssues {
  constructor(readonly issues: ValidationIssues['issues']) {
    super('invalid');
  }
}
const text: ActionSchema<string> = {
  safeParse: (input) =>
    typeof input === 'string'
      ? { success: true, data: input }
      : { success: false, error: new Invalid([{ path: [], message: 'Type something.' }]) },
};

function build(
  overrides: Partial<
    Parameters<typeof createActionRunner<{ org: string }, { orgId: string }, string, Code>>[0]
  > = {},
) {
  const steps: string[] = [];
  const audited: unknown[] = [];
  const runner = createActionRunner<{ org: string }, { orgId: string }, string, Code>({
    toActionError: createToActionError<Code>({
      app: 'test',
      isDomainError: (error): error is Refusal => error instanceof Refusal,
      isValidationError: (error): error is Invalid => error instanceof Invalid,
    }),
    requireContext: async () => (steps.push('context'), { org: 'o1' }),
    assertPlanAllows: async (_context, kind) => void steps.push(`plan:${kind.write ? 'write' : 'read'}`),
    toDomainContext: (context) => ({ orgId: context.org }),
    scope: (context, work) => (steps.push(`scope:${context.org}`), work()),
    requirePermission: async (_ctx, permission, data) =>
      void steps.push(`permission:${permission}:${String(data)}`),
    auditDenied: (context) => void audited.push(context),
    revalidate: () => void steps.push('revalidate'),
    ...overrides,
  });
  return { runner, steps, audited };
}

afterEach(() => vi.restoreAllMocks());

describe('validationFields', () => {
  it('keeps the first message of each dotted path and files a whole input issue under form', () => {
    expect(
      validationFields({
        issues: [
          { path: ['a', 0, 'b'], message: 'First.' },
          { path: ['a', 0, 'b'], message: 'Second.' },
          { path: [], message: 'Whole.' },
        ],
      }),
    ).toEqual({ 'a.0.b': 'First.', form: 'Whole.' });
  });
});

describe('createToActionError', () => {
  it('maps first, classifies second, and logs the original of an unknown error', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const raw = new Error('pg: KL003');
    const toActionError = createToActionError<Code>({
      app: 'books',
      isDomainError: (error): error is Refusal => error instanceof Refusal,
      isValidationError: (error): error is Invalid => error instanceof Invalid,
      mapError: (error) => (error === raw ? new Refusal('CONFLICT', 'Closed.') : error),
    });
    expect(toActionError(raw)).toEqual({ code: 'CONFLICT', message: 'Closed.', fields: undefined });
    expect(toActionError(new Invalid([{ path: ['x'], message: 'No.' }]))).toEqual({
      code: 'VALIDATION',
      message: ACTION_VALIDATION_MESSAGE,
      fields: { x: 'No.' },
    });
    expect(logged).not.toHaveBeenCalled();
    const other = new Error('secret detail');
    expect(toActionError(other)).toEqual({ code: 'INTERNAL', message: ACTION_INTERNAL_MESSAGE });
    expect(logged).toHaveBeenCalledWith('[books] action failed', other);
  });
});

describe('createActionRunner', () => {
  it('runs the steps in one order and returns the data', async () => {
    const { runner, steps, audited } = build();
    const result = await runner.run(text, 'hi', async (data, ctx) => `${data}@${ctx.orgId}`, {
      permission: 'edit',
    });
    expect(result).toEqual({ ok: true, data: 'hi@o1' });
    expect(steps).toEqual(['context', 'plan:write', 'scope:o1', 'permission:edit:hi', 'revalidate']);
    expect(audited).toEqual([]);
  });

  it('answers a bad input before the session is read', async () => {
    const { runner, steps } = build();
    expect(await runner.run(text, 7, async () => 1, { permission: 'edit' })).toEqual({
      ok: false,
      error: { code: 'VALIDATION', message: ACTION_VALIDATION_MESSAGE, fields: { form: 'Type something.' } },
    });
    expect(steps).toEqual([]);
  });

  it('never runs the handler when the plan gate or the permission refuses', async () => {
    const handler = vi.fn(async () => 1);
    const gated = build({
      assertPlanAllows: async () => {
        throw new Refusal('CONFLICT', 'View only.');
      },
    });
    expect(await gated.runner.run(text, 'hi', handler, { permission: 'edit' })).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' },
    });
    expect(gated.steps).toEqual(['context']);
    expect(gated.audited).toEqual([]);

    const denied = build({
      requirePermission: async () => {
        throw new Refusal('FORBIDDEN', 'No.');
      },
    });
    expect(await denied.runner.run(text, 'hi', handler, { permission: 'edit' })).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'No.' },
    });
    expect(denied.audited).toEqual([{ org: 'o1' }]);
    expect(denied.steps).not.toContain('revalidate');
    expect(handler).not.toHaveBeenCalled();
  });

  it('does not audit a refusal that comes before the person is known', async () => {
    const { runner, audited } = build({
      requireContext: async () => {
        throw new Refusal('FORBIDDEN', 'Sign in.');
      },
    });
    expect(await runner.run(text, 'hi', async () => 1, { permission: 'edit' })).toMatchObject({
      ok: false,
    });
    expect(audited).toEqual([]);
  });

  it('passes read to the plan gate, skips the refresh when told to, and calls afterSuccess last', async () => {
    const after = vi.fn();
    const { runner, steps } = build({ afterSuccess: (...args) => (steps.push('after'), after(...args)) });
    await runner.run(text, 'hi', async () => 1, { permission: 'edit', read: true, revalidate: false });
    expect(steps).toEqual(['context', 'plan:read', 'scope:o1', 'permission:edit:hi', 'after']);
    await runner.run(text, 'hi', async () => 1, { permission: 'edit' });
    expect(steps.slice(-2)).toEqual(['revalidate', 'after']);
    expect(after).toHaveBeenLastCalledWith({ org: 'o1' }, { orgId: 'o1' }, { permission: 'edit' });
  });

  it('wraps the whole action, bad input included, when given around', async () => {
    const seen: boolean[] = [];
    const { runner } = build({
      around: async (_options, work) => {
        const result = await work();
        seen.push(result.ok);
        return result;
      },
    });
    await runner.run(text, 7, async () => 1, { permission: 'edit' });
    await runner.run(text, 'hi', async () => 1, { permission: 'edit' });
    expect(seen).toEqual([false, true]);
  });

  it('runs a public action with no session and only when the caller names the public permission', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { runner, steps } = build();
    const handler = vi.fn(async (data: string) => data.length);
    expect(await runner.runPublic(text, 'hello', handler, { permission: 'public-form' })).toEqual({
      ok: true,
      data: 5,
    });
    expect(await runner.runPublic(text, 1, handler, { permission: 'public-form' })).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION',
        message: PUBLIC_ACTION_VALIDATION_MESSAGE,
        fields: { form: 'Type something.' },
      },
    });
    expect(steps).toEqual([]);
    handler.mockClear();
    expect(await runner.runPublic(text, 'hello', handler, { permission: 'edit' as 'public-form' })).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: ACTION_INTERNAL_MESSAGE },
    });
    expect(handler).not.toHaveBeenCalled();
  });
});
