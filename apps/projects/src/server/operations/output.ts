/** The output operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { logOutput } from '@/server/domain/programs';
import { logOutputInputSchema } from '@/lib/program-types';
import { containerKey } from '@/server/actions/program-schemas';
import { operation } from './_operation';

export const logSchema = z.object({ key: containerKey }).and(logOutputInputSchema);

export const logOutputOperation = operation(logSchema, (data, ctx) =>
  logOutput(ctx, data.key, { date: data.date, entries: data.entries, endOfDay: data.endOfDay }),
);
