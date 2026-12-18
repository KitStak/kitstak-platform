import { expect, it, vi } from 'vitest';
import { auditForbidden } from './forbidden';
import { authMemberScope, requestActor, runAuthMember } from './request-actor';

it('uses the verified actor and workspace for each concurrent denial and restores the surrounding scope', async () => {
  await runAuthMember('outer', 'outer', async () => {
    await Promise.all(
      ['1', '2'].map(async (suffix) => {
        const actorId = '11111111-1111-4111-8111-11111111111' + suffix;
        const orgId = '22222222-2222-4222-8222-22222222222' + suffix;
        const execute = vi.fn(async () => {
          await Promise.resolve();
          expect(requestActor()).toBe(actorId);
          expect(authMemberScope()).toEqual({ orgId });
          return [];
        });
        await auditForbidden('projects', actorId, orgId, (work) => work({ execute }));
        expect(execute).toHaveBeenCalledTimes(1);
        await expect(execute.mock.results[0]!.value).resolves.toEqual([]);
      }),
    );
    expect(requestActor()).toBe('outer');
    expect(authMemberScope()).toEqual({ orgId: 'outer' });
  });
});

it('does not replace the refusal or log request or database details on an audit failure', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await auditForbidden(
      'pulse',
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      async () => {
        throw new Error('sensitive database error');
      },
    );
    expect(report.mock.calls).toEqual([['[audit] unable to record auth.forbidden', { source: 'pulse' }]]);
  } finally {
    report.mockRestore();
  }
});
