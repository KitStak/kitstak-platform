import { apiUploadRoute } from '@/server/http/api';
import { checkStatement, importStatement } from '@/server/domain/bank-import';
import { DomainError } from '@/server/errors';
import { STATEMENT_MAX_BYTES } from '@/lib/bank-statement';

export const maxDuration = 60;

/**
 * `POST /api/v1/bank/statements` (SPEC 4.9, 7.1 "Bank lines"): one CSV, OFX or QFX statement for one
 * bank or card account. Form fields: `file`, `bankAccountId`, `mode` (`check` reads and says what
 * would come in; `import` brings the new lines in) and, for a CSV whose columns a person picked by
 * hand, `columns` (JSON `[{ header, column }]`). Needs `bank:reconcile`.
 */
export const POST = apiUploadRoute(
  async ({ ctx, form }) => {
    const file = form.get('file');
    if (!(file instanceof File))
      throw new DomainError('VALIDATION', 'Pick the statement file you downloaded from your bank.');
    if (file.size > STATEMENT_MAX_BYTES)
      throw new DomainError(
        'VALIDATION',
        'This file is over 5 MB. Download a shorter date range from your bank.',
      );
    const bankAccountId = form.get('bankAccountId');
    if (typeof bankAccountId !== 'string' || !bankAccountId)
      throw new DomainError('VALIDATION', 'Pick the account this statement is for.');
    let columns: { header: string; column: string | null }[] | undefined;
    const rawColumns = form.get('columns');
    if (typeof rawColumns === 'string' && rawColumns) {
      try {
        const parsed: unknown = JSON.parse(rawColumns);
        if (Array.isArray(parsed)) {
          columns = parsed
            .filter(
              (item): item is { header: unknown; column: unknown } =>
                typeof item === 'object' && item !== null,
            )
            .map((item) => ({
              header: String(item.header ?? '').slice(0, 200),
              column: typeof item.column === 'string' ? item.column.slice(0, 40) : null,
            }))
            .slice(0, 200);
        }
      } catch {
        throw new DomainError('VALIDATION', 'The column choices did not arrive. Pick them again.');
      }
    }
    const text = await file.text();
    const input = { bankAccountId, fileName: file.name, text, columns };
    return form.get('mode') === 'import' ? importStatement(ctx, input) : checkStatement(ctx, input);
  },
  { permission: ['bank:reconcile'] },
);
