import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { defineOperation } from './operation';

it('binds the parsed output and application context without running the operation during registration', async () => {
  const operation = defineOperation<{ workspace: string }>();
  const schema = z
    .string()
    .trim()
    .min(1)
    .transform((value) => value.length);
  const handler = vi.fn((size: number, ctx: { workspace: string }) => Promise.resolve([ctx.workspace, size]));
  const action = operation(schema, handler);
  expect(action.schema.safeParse(' ').success).toBe(false);
  expect(handler).not.toHaveBeenCalled();
  await expect(action.run(action.schema.parse(' test '), { workspace: 'one' })).resolves.toEqual(['one', 4]);
  expect(handler).toHaveBeenCalledTimes(1);
});
