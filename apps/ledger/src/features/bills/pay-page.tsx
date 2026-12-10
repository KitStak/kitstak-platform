import 'server-only';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { PageBlocked } from '@/features/access/page-blocked';
import { payRunData } from '@/server/domain/payables-reads';
import { ledgerPage } from '@/server/page';
import { routes } from '@/lib/routes';
import { PayRun } from './pay-run';

/** `/bills/pay` (SPEC 6): the pay run. */
export async function PayBillsPage() {
  const page = await ledgerPage('/bills/pay', 'bills');
  if (page.locked) return null;
  if (page.blocked || !page.can('bill:pay')) return <PageBlocked title="Pay bills" role={page.access.role} />;
  const data = await payRunData(page.ctx);
  return (
    <Page
      title="Pay bills"
      subtitle="Pick what you are paying today. Ledger records the payments; it does not move money."
      actions={
        <ButtonLink href={routes.bills()} variant="secondary">
          All bills
        </ButtonLink>
      }
      width="full"
    >
      <PayRun data={data} />
    </Page>
  );
}
