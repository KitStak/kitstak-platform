import { expect, it } from 'vitest';
import { z } from 'zod';
import { operationsFor } from './operation';

it('passes parsed values and the caller context to the original handler', async () => {
  const operation = operationsFor<{ orgId: string }>();
  const schema = z.object({ units: z.string().transform(Number) });
  const handler = operation(schema, async ({ units }, ctx) => [ctx.orgId, units + 1]);
  expect(handler.schema).toBe(schema);
  expect(await handler.run(handler.schema.parse({ units: '4' }), { orgId: 'A' })).toEqual(['A', 5]);
});
