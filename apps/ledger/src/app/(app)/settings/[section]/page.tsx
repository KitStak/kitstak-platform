import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { PageBlocked } from '@/features/access/page-blocked';
import { SETTINGS_SECTIONS } from '@/features/routes/catalog';
import { PeopleList } from '@/features/settings/people-list';
import { MathPage } from '@/features/settings/math';
import { listNumbering, listPeople } from '@/server/domain/setup-reads';
import { reminderSetup } from '@/server/domain/reminders';
import { RemindersEditor } from '@/features/settings/reminders-editor';
import { ApprovalsEditor } from '@/features/settings/approvals-editor';
import { approvalSettings } from '@/server/domain/bill-settings';
import {
  AccountsSection,
  AppsSection,
  ItemsSection,
  TaxSection,
  TermsSection,
} from '@/features/setup/sections';
import { ShowTabs } from '@/features/setup/parts';
import { ledgerPage, type LedgerPage } from '@/server/page';
import { CloseTemplateEditor } from '@/features/settings/close-template-editor';
import { closeTemplate } from '@/server/domain/close-template';
import { GeneralEditor } from '@/features/settings/general-editor';
import { SamplePanel } from '@/features/settings/sample-panel';
import { AuditLogView } from '@/features/reports/more-reports';
import { getGeneralSettings } from '@/server/domain/general-settings';
import { sampleState } from '@/server/domain/sample';
import { formatIsoDate } from '@/lib/dates';

export const metadata: Metadata = { title: 'Settings' };

const LISTS = new Set(['accounts', 'terms', 'items', 'tax']);
const DOC_WORDS: Readonly<Record<string, string>> = {
  invoice: 'Invoices',
  credit_note: 'Credit notes',
  journal: 'Entries',
  bill: 'Bills',
  payment: 'Payments',
  expense: 'Expenses',
  vendor_credit: 'Vendor credits',
  bill_payment: 'Bill payments',
  reimbursement_payment: 'Payments to people',
  estimate: 'Estimates',
};

type Query = Readonly<Record<string, string | undefined>>;

async function SectionBody({
  slug,
  page,
  archived,
  query,
}: {
  readonly slug: string;
  readonly page: LedgerPage;
  readonly archived: boolean;
  readonly query: Query;
}) {
  if (slug === 'general')
    return (
      <GeneralEditor settings={await getGeneralSettings(page.ctx)} canManage={page.can('settings:manage')} />
    );
  if (slug === 'sample') {
    const state = await sampleState(page.ctx);
    const loadedOn = state.loadedAt ? formatIsoDate(state.loadedAt.toISOString().slice(0, 10)) : null;
    return (
      <SamplePanel
        loaded={state.loadedAt !== null}
        loadedOn={loadedOn}
        invoices={state.invoices}
        bills={state.bills}
        payments={state.payments}
        canManage={page.can('settings:manage')}
      />
    );
  }
  if (slug === 'audit') return <AuditLogView page={page} query={query} path="/settings/audit" />;
  if (slug === 'people') {
    const people = await listPeople(page.ctx);
    return <PeopleList people={people} actorRole={page.access.role} canManage={page.can('roles:manage')} />;
  }
  if (slug === 'accounts') return <AccountsSection page={page} archived={archived} />;
  if (slug === 'terms') return <TermsSection page={page} archived={archived} />;
  if (slug === 'items') return <ItemsSection page={page} archived={archived} />;
  if (slug === 'tax') return <TaxSection page={page} archived={archived} />;
  if (slug === 'apps') return <AppsSection page={page} />;
  if (slug === 'numbering') {
    const rows = await listNumbering(page.ctx);
    return (
      <ul className="divide-y divide-border-subtle" data-testid="numbering-list">
        {rows.map((row) => (
          <li key={row.docType} className="flex justify-between py-2 text-sm">
            <span className="text-fg">{DOC_WORDS[row.docType] ?? row.docType}</span>
            <span className="font-mono text-fg-muted tabular-nums">Next: {row.next}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (slug === 'reminders') {
    const setup = await reminderSetup(page.ctx);
    return (
      <RemindersEditor
        canManage={page.can('settings:manage')}
        enabled={setup.enabled}
        graceDays={setup.graceDays}
        initial={setup.rules.map((rule) => ({
          offsetDays: String(rule.offsetDays),
          repeat: rule.repeatEveryDays !== null,
          repeatEveryDays: rule.repeatEveryDays ? String(rule.repeatEveryDays) : '',
          maxCount: rule.maxCount ? String(rule.maxCount) : '',
          subject: rule.subject,
          body: rule.body,
          active: rule.active,
        }))}
      />
    );
  }
  if (slug === 'approvals')
    return (
      <ApprovalsEditor settings={await approvalSettings(page.ctx)} canManage={page.can('settings:manage')} />
    );
  if (slug === 'close') {
    const data = await closeTemplate(page.ctx);
    return (
      <CloseTemplateEditor rows={data.rows} people={data.people} canManage={page.can('settings:manage')} />
    );
  }
  if (slug === 'math') return <MathPage />;
  notFound();
}

export default async function RoutePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly section: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { section } = await params;
  const raw = await searchParams;
  const { show } = raw;
  const query: Query = Object.fromEntries(
    Object.entries(raw)
      .map(([key, value]) => [key, Array.isArray(value) ? value[0] : value])
      .filter(([key]) => key !== 'show'),
  );
  const archived = show === 'archived' && LISTS.has(section);
  const meta = SETTINGS_SECTIONS.find((entry) => entry.slug === section);
  if (!meta) notFound();
  const page = await ledgerPage(`/settings/${section}`, 'settings');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title={meta.title} role={page.access.role} />;
  return (
    <Page
      title={meta.title}
      subtitle={meta.description}
      actions={
        <ButtonLink href="/settings" variant="secondary">
          All settings
        </ButtonLink>
      }
      tabs={LISTS.has(section) ? <ShowTabs path={`/settings/${section}`} archived={archived} /> : undefined}
    >
      <Panel>
        <SectionBody slug={section} page={page} archived={archived} query={query} />
      </Panel>
    </Page>
  );
}
