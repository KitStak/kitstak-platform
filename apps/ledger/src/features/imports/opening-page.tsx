import 'server-only';
import Link from 'next/link';
import { Check, Circle, Lock } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { cn } from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { getOpening } from '@/server/domain/opening';
import { ledgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { FinishOpening, OpeningDateForm } from './opening-controls';

interface Step {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly done: boolean;
  readonly status: string;
  readonly href?: string;
  readonly cta?: string;
}

/**
 * `/import/opening` (SPEC 7.2): the move from QuickBooks or a spreadsheet, in the order the books
 * need it. Each step says what file to export from the old books and shows what has come in.
 */
export async function OpeningPage() {
  const page = await ledgerPage('/import/opening', 'import');
  if (page.locked) return null;
  if (page.blocked || !page.can('import:run'))
    return <PageBlocked title="Move from QuickBooks" role={page.access.role} />;
  const state = await getOpening(page.ctx);
  const finished = state.finishedMonth !== null;
  const dated = state.openingDate !== null;
  const steps: Step[] = [
    {
      id: 'accounts',
      title: 'Chart of accounts',
      body: 'In QuickBooks: Reports, Account List, Export to Excel, save as CSV. Ledger reads the QuickBooks column names.',
      done: state.accounts > 0,
      status: state.accounts > 0 ? `${state.accounts} of your own accounts` : 'Not yet',
      href: routes.newImport('accounts'),
      cta: 'Import accounts',
    },
    {
      id: 'lists',
      title: 'Customers, vendors and items',
      body: 'Customer Contact List, Vendor Contact List and Product/Service List, each exported to CSV.',
      done: state.customers > 0 && state.vendors > 0,
      status: `${state.customers} customers, ${state.vendors} vendors`,
      href: routes.newImport('customers'),
      cta: 'Import lists',
    },
    {
      id: 'balances',
      title: 'Opening balances',
      body: 'Trial Balance as of the opening date. Leave out Money owed to you and Bills to pay: your open invoices and bills make those two.',
      done: state.balancesPosted,
      status: state.balancesPosted ? 'Posted on the opening date' : 'Not yet',
      href: routes.newImport('opening_balances'),
      cta: 'Import the trial balance',
    },
    {
      id: 'invoices',
      title: 'Open invoices',
      body: 'A/R Aging Detail as of the opening date. Type the total of Money owed to you from the old books; the file must add up to it to the cent.',
      done: state.openInvoices.count > 0,
      status:
        state.openInvoices.count > 0
          ? `${state.openInvoices.count} invoices, ${formatCents(state.openInvoices.totalCents)} still owed`
          : 'Not yet',
      href: routes.newImport('open_invoices'),
      cta: 'Import open invoices',
    },
    {
      id: 'bills',
      title: 'Open bills',
      body: 'Unpaid Bills as of the opening date, with the total of Bills to pay from the old books.',
      done: state.openBills.count > 0,
      status:
        state.openBills.count > 0
          ? `${state.openBills.count} bills, ${formatCents(state.openBills.totalCents)} to pay`
          : 'Not yet',
      href: routes.newImport('open_bills'),
      cta: 'Import open bills',
    },
  ];
  const ready = dated && !finished && state.balancesPosted;
  return (
    <Page
      title="Move from QuickBooks"
      subtitle="Bring your books over in seven steps. Every file is checked row by row before anything is saved, and the totals must match your old books to the cent."
      width="narrow"
      actions={
        <ButtonLink href={routes.importCenter()} variant="secondary">
          All imports
        </ButtonLink>
      }
    >
      <ol className="flex flex-col gap-4" data-testid="opening-steps">
        <li>
          <Panel title="1. Pick your opening date">
            <p className="mb-3 text-sm text-fg-secondary">
              Your books start in Ledger the day after this date. Balances, open invoices and open bills are
              all dated on it. Pick a date your old books are closed through, like December 31.
            </p>
            <OpeningDateForm value={state.openingDate} locked={finished || !page.can('settings:manage')} />
          </Panel>
        </li>
        {steps.map((step, index) => (
          <li key={step.id}>
            <section
              className="rounded-xl border border-border-subtle bg-surface p-4"
              data-testid={`opening-step-${step.id}`}
              data-done={step.done}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 gap-3">
                  <span
                    aria-hidden
                    className={cn(
                      'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full',
                      step.done ? 'bg-success-subtle text-success-text' : 'bg-sunken text-fg-muted',
                    )}
                  >
                    {step.done ? <Check className="size-4" /> : <Circle className="size-3" />}
                  </span>
                  <div className="min-w-0">
                    <h2 className="font-medium text-fg">
                      {index + 2}. {step.title}
                    </h2>
                    <p className="mt-1 text-sm text-fg-secondary">{step.body}</p>
                    <p className="mt-2 text-sm text-fg">{step.status}</p>
                  </div>
                </div>
                {step.href && !finished && (dated || index < 2) ? (
                  <ButtonLink href={step.href} variant={step.done ? 'secondary' : 'primary'} size="sm">
                    {step.cta}
                  </ButtonLink>
                ) : null}
              </div>
            </section>
          </li>
        ))}
        <li>
          <Panel title="7. Finish the opening">
            {finished ? (
              <p className="flex items-center gap-2 text-sm text-fg" data-testid="opening-finished">
                <Lock aria-hidden className="size-4 text-fg-muted" />
                Finished. {formatIsoDate(state.openingDate)} and everything before it is closed for good as
                Before Ledger.
              </p>
            ) : (
              <div className="flex flex-col gap-3">
                <p className="text-sm text-fg-secondary">
                  Check the{' '}
                  <Link
                    href={routes.report('balance-sheet')}
                    className="text-fg underline underline-offset-2"
                  >
                    balance sheet
                  </Link>{' '}
                  and{' '}
                  <Link
                    href={routes.report('trial-balance')}
                    className="text-fg underline underline-offset-2"
                  >
                    trial balance
                  </Link>{' '}
                  as of the opening date against your old books. Then finish: the opening month and every
                  month before it close for good, so the history you brought over cannot drift.
                </p>
                <div>
                  {dated && page.can('period:close') ? (
                    <FinishOpening openingDate={state.openingDate!} ready={ready} />
                  ) : (
                    <p className="text-sm text-fg-muted">
                      Set the opening date and bring in your opening balances first.
                    </p>
                  )}
                </div>
              </div>
            )}
          </Panel>
        </li>
      </ol>
    </Page>
  );
}
