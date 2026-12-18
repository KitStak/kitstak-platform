import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { auditSignInFailure } from './password-policy-plugin';

it('uses one audit query for every failed sign-in including an unknown subject', async () => {
  const execute = vi.fn().mockResolvedValue([]);
  await auditSignInFailure({ execute }, null);
  expect(execute).toHaveBeenCalledTimes(1);
  execute.mockRejectedValueOnce(new Error('unavailable'));
  await expect(auditSignInFailure({ execute }, randomUUID())).resolves.toBeUndefined();
  expect(execute).toHaveBeenCalledTimes(2);
});
