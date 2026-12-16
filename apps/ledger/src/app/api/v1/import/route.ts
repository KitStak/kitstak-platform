import { z } from 'zod';
import { apiRoute, readJson } from '@/server/http/api';
import { checkSetupImport } from '@/server/domain/setup-import';
import { SETUP_STREAMS } from '@/server/csv/streams';
import { DOC_STREAMS, isDocStream } from '@/server/csv/doc-streams';
import { checkDocImport } from '@/server/domain/doc-import';
import { DomainError } from '@/server/errors';

/** Route handlers may take a large body; the file is read as text in the browser and sent as JSON. */
export const maxDuration = 60;

const bodySchema = z.object({
  stream: z.enum([...SETUP_STREAMS, ...DOC_STREAMS]),
  fileName: z.string().trim().max(200).nullable().optional(),
  text: z.string().min(1, 'The file is empty.'),
  /** Open invoices and open bills: the total in the old books, in cents, as text. */
  expectedCents: z
    .string()
    .regex(/^\d{1,15}$/, 'Type the total of your old books.')
    .nullable()
    .optional(),
});

/** `POST /api/v1/import`: the check step of an import (SPEC 7). Answers the batch id and counts; saves no record. */
export const POST = apiRoute(
  async ({ ctx, request }) => {
    const parsed = bodySchema.safeParse(await readJson(request));
    if (!parsed.success)
      throw new DomainError(
        'VALIDATION',
        parsed.error.issues[0]?.message ?? 'Pick what the file holds and a CSV file.',
      );
    const { stream, fileName, text, expectedCents } = parsed.data;
    if (isDocStream(stream))
      return checkDocImport(ctx, {
        stream,
        fileName: fileName ?? null,
        text,
        options: { expectedCents: expectedCents ?? null },
      });
    return checkSetupImport(ctx, { stream, fileName: fileName ?? null, text });
  },
  { permission: ['import:run'] },
);
