/** The import operations that both the import routes and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';

/** A file as the import center opens it: the kind of data and its header row. */
export const createImportSchema = z.object({
  stream: z.string().min(1).max(40),
  fileName: z.string().max(300).nullable().optional(),
  fileSize: z.number().int().min(0).max(100_000_000).nullable().optional(),
  fileHash: z.string().max(128).nullable().optional(),
  delimiter: z.enum([',', ';', '\t']).nullable().optional(),
  headers: z.array(z.string().max(2000)).min(1).max(200),
});

export const importOptions = z
  .object({
    mode: z.enum(['all_or_nothing', 'skip_bad_rows']),
    dateOrder: z.enum(['MDY', 'DMY']).nullable(),
    createMissing: z.boolean(),
    createLaborClasses: z.boolean(),
    lookalikes: z.enum(['skip', 'add']),
  })
  .partial();

/** For each header: the column it feeds, or null to ignore it. */
export const importMapping = z.array(z.string().max(60).nullable()).max(200);

export const checkImportSchema = z.object({
  mapping: importMapping.optional(),
  options: importOptions.optional(),
  savePresetAs: z.string().max(80).nullable().optional(),
});

export const appendRowsSchema = z.object({
  rows: z
    .array(
      z.object({ n: z.number().int().min(2).max(10_000_000), cells: z.array(z.string().max(4000)).max(200) }),
    )
    .max(1000),
  done: z.boolean().optional(),
});
