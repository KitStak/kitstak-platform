import 'server-only';
import { Download } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { BlockedPage } from '@/features/people/blocked';
import { readPayrollCodes } from '@/server/domain/payroll-codes';
import { readExportCenter } from '@/server/domain/payroll-export';
import { pageFor } from '@/server/page';
import { routes } from '@/lib/routes';
import { ExportView } from './export-view';

/** `/time/export` (docs/crew/SPEC.md 6.1, 7.1): approved weeks to a payroll file, with the export log. `export:payroll` only. */
export async function PayrollExportPage() {
  const { ctx, can, locked, access } = await pageFor(routes.timeExport());
  if (locked) return null;
  if (!can('export:payroll')) return <BlockedPage title="Payroll export" role={access.role} />;
  const [center, codes] = await Promise.all([readExportCenter(ctx), readPayrollCodes(ctx)]);
  return (
    <Page
      title="Payroll export"
      icon={<Download aria-hidden className="size-6 text-icon" />}
      subtitle="Send approved hours to payroll as a file. Every export is logged."
      actions={
        <ButtonLink href={routes.time()} variant="secondary">
          Timesheets
        </ButtonLink>
      }
    >
      <ExportView center={center} codes={codes} />
    </Page>
  );
}
