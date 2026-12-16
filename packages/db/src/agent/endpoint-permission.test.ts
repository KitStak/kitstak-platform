import { expect, it, vi } from 'vitest';
import { agentAction, matchesActionPolicy } from './endpoint';

it.each(['read', 'write'] as const)(
  'authorizes each token %s against the current actor before running',
  async (level) => {
    const ctx = { userId: 'caller', orgId: 'org' };
    const permission = vi.fn(async (_actor: typeof ctx, _input: string) => {});
    const operation = { schema: { parse: String }, run: vi.fn(async (value: string) => value) };
    const action = agentAction(level, permission, operation);
    await expect(action.run('input', ctx)).resolves.toBe('input');
    permission.mockRejectedValueOnce(new Error('revoked'));
    await expect(action.run('other', ctx)).rejects.toThrow('revoked');
    expect(permission).toHaveBeenLastCalledWith(ctx, 'other');
    expect(operation.run).toHaveBeenCalledTimes(1);
  },
);

it('refuses a matching name and scope when a handler needs different permissions', () => {
  const name = 'price_card.publish';
  const checks = { 'projects.pricing.manage': [name] };
  expect(matchesActionPolicy('projects', name, 'write', checks)).toBe(true);
  expect(matchesActionPolicy('projects', name, 'write', { 'projects.projects.read': [name] })).toBe(false);
  expect(matchesActionPolicy('projects', name, 'write', {})).toBe(false);
  expect(matchesActionPolicy('projects', name, 'read', checks)).toBe(false);
  expect(matchesActionPolicy('ledger', name, 'write', checks)).toBe(false);
});
