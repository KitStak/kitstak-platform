/** The import options that both the import center and the agent endpoint take (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';

export const importOptions = z.object({
  mode: z.enum(['all', 'skip']).optional(),
  makeNumbers: z.boolean().optional(),
  makeAgencies: z.boolean().optional(),
  makeSkills: z.boolean().optional(),
});
export const importHeaders = z.array(z.string().max(200)).min(1).max(200);
/** For each header: the column it feeds, or null to ignore it. */
export const importColumns = z.array(z.string().max(60).nullable()).min(1).max(200);
