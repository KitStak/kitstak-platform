'use client';
/**
 * Match accounts (docs/ledger/SPEC.md 8.2): five short steps, each with Ledger's suggestion already
 * picked. Accounts (by number, then name, or the role QuickBooks keeps itself), terms, customers and
 * vendors, open invoices and bills that are already in QuickBooks, then the start date and how sales
 * tax goes. Nothing is saved until the last step.
 */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useUnsavedChanges } from '@kitstak/ui/primitives/unsaved-changes';
import { Check, Search } from 'lucide-react';
import { BrandLoader } from '@/components/ledger/brand-loader';
import { Badge, Button, Checkbox, Field, Input, IsoDatePicker, Select, toast } from '@/components/ui';
import { saveMappingAction } from '@/server/actions/sync';
import type { WizardData } from '@/server/domain/sync-mapping';
import { formatCents } from '@/lib/money';
import { formatIsoDate } from '@/lib/dates';

const STEPS = [
  'Accounts',
  'Terms',
  'Customers and vendors',
  'Already in QuickBooks',
  'Start date and tax',
] as const;
const CREATE = 'create';
const SKIP = 'skip';
const BY_WORDS = {
  number: 'Same number',
  name: 'Same name',
  role: 'Same kind',
  email: 'Same email',
} as const;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function Stepper({ current, onPick }: { readonly current: number; readonly onPick: (step: number) => void }) {
  return (
    <ol className="flex flex-wrap gap-2" aria-label="Steps" data-testid="map-steps">
      {STEPS.map((title, index) => {
        const state = index < current ? 'done' : index === current ? 'current' : 'next';
        return (
          <li key={title}>
            <button
              type="button"
              onClick={() => onPick(index)}
              aria-current={state === 'current' ? 'step' : undefined}
              className={`inline-flex h-8 items-center gap-2 rounded-full px-3 text-sm focus-visible:outline-2 focus-visible:outline-focus ${state === 'current' ? 'bg-primary text-primary-fg' : state === 'done' ? 'bg-primary-selected text-primary-text' : 'bg-muted text-fg-muted hover:bg-hover'}`}
            >
              <span className="tabular-nums">
                {state === 'done' ? <Check aria-hidden className="size-3.5" /> : index + 1}
              </span>
              <span className={state === 'current' ? '' : 'hidden sm:inline'}>{title}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function Filter({
  value,
  onChange,
  label,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly label: string;
}) {
  return (
    <div className="relative w-full sm:w-72">
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-fg-muted"
      />
      <Input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={label}
        aria-label={label}
        className="pl-8"
      />
    </div>
  );
}

export function MappingWizard({ data }: { readonly data: WizardData }) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [pending, start] = useTransition();
  const [onlyUsed, setOnlyUsed] = useState(true);
  const [filter, setFilter] = useState('');
  const initialAccounts = () =>
    Object.fromEntries(
      data.accounts.map((row) => [
        row.id,
        row.current ??
          (row.suggestion.kind === 'match'
            ? row.suggestion.remoteId
            : row.used || row.systemKey
              ? CREATE
              : SKIP),
      ]),
    );
  const [accounts, setAccounts] = useState<Record<string, string>>(initialAccounts);
  const [terms, setTerms] = useState<Record<string, string>>(() =>
    Object.fromEntries(data.terms.map((row) => [row.id, row.current ?? row.suggestion ?? CREATE])),
  );
  const [parties, setParties] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      data.parties.map((row) => [
        `${row.kind}:${row.id}`,
        row.current ?? (row.suggestion.kind === 'match' ? row.suggestion.remoteId : CREATE),
      ]),
    ),
  );
  const [openings, setOpenings] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      data.openings.map((row) => [`${row.kind}:${row.id}`, Boolean(row.current ?? row.found)]),
    ),
  );
  const [startDate, setStartDate] = useState(data.startDate);
  const [taxMode, setTaxMode] = useState<'item_liability' | 'clearing_journal'>(data.taxMode);

  // The matches Ledger picked are not the person's work: only a choice they changed is.
  const choices = JSON.stringify([accounts, terms, parties, openings, startDate, taxMode]);
  const [opened] = useState(choices);
  const { guard, leave } = useUnsavedChanges(choices !== opened, router.push);
  // Every step starts with its whole list: a search left behind would hide rows on another step.
  const goTo = (next: number) => {
    setFilter('');
    setStep(next);
  };

  const accountOptions = useMemo(
    () => [
      { value: CREATE, label: 'Create it in QuickBooks' },
      { value: SKIP, label: 'Leave out for now' },
      ...[...data.remoteAccounts]
        .filter((row) => row.active)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((row) => ({
          value: row.id,
          label: `${row.number ? `${row.number} ` : ''}${row.name}`,
          description: row.type,
        })),
    ],
    [data.remoteAccounts],
  );
  const termOptions = useMemo(
    () => [
      { value: CREATE, label: 'Make it in QuickBooks when first used' },
      ...data.remoteTerms.map((row) => ({ value: row.id, label: row.name })),
    ],
    [data.remoteTerms],
  );
  const customerOptions = useMemo(
    () => [
      { value: CREATE, label: 'Make it in QuickBooks on first send' },
      ...data.remoteCustomers
        .filter((row) => row.active)
        .map((row) => ({ value: row.id, label: row.name, description: row.email ?? undefined })),
    ],
    [data.remoteCustomers],
  );
  const vendorOptions = useMemo(
    () => [
      { value: CREATE, label: 'Make it in QuickBooks on first send' },
      ...data.remoteVendors
        .filter((row) => row.active)
        .map((row) => ({ value: row.id, label: row.name, description: row.email ?? undefined })),
    ],
    [data.remoteVendors],
  );

  const needle = filter.trim().toLowerCase();
  const shownAccounts = data.accounts.filter(
    (row) =>
      (!onlyUsed || row.used || row.systemKey) &&
      (needle === '' || `${row.number} ${row.name}`.toLowerCase().includes(needle)),
  );
  const shownParties = data.parties.filter((row) => needle === '' || row.name.toLowerCase().includes(needle));
  const creating = Object.values(accounts).filter((value) => value === CREATE).length;
  const leftOut = data.accounts.filter((row) => accounts[row.id] === SKIP && row.used).length;
  const vendorRenamed = data.parties.filter((row) => row.kind === 'vendor' && row.displayName !== row.name);

  const save = () =>
    start(async () => {
      const result = await saveMappingAction({
        accounts: Object.entries(accounts).map(([id, choice]) => ({ id, choice })),
        terms: Object.entries(terms).map(([id, choice]) => ({ id, choice })),
        parties: Object.entries(parties).map(([key, choice]) => ({
          kind: key.split(':')[0] as 'customer' | 'vendor',
          id: key.split(':')[1]!,
          choice,
        })),
        openings: data.openings.map((row) => ({
          kind: row.kind,
          id: row.id,
          choice: openings[`${row.kind}:${row.id}`] ? (row.current ?? row.found ?? '') : '',
        })),
        startDate,
        taxMode,
      });
      if (!result.ok) {
        toast.error(result.error.message);
        if (result.error.fields?.accounts) goTo(0);
        return;
      }
      toast.success(
        `Matches saved${result.data.created > 0 ? `, ${plural(result.data.created, 'account', 'accounts')} made in QuickBooks` : ''}. ${plural(result.data.queued, 'record is', 'records are')} in line to go.`,
      );
      router.push('/settings/accounting');
      router.refresh();
    });

  if (pending)
    return (
      <>
        <BrandLoader label="Saving your matches with QuickBooks" />
        {guard}
      </>
    );

  return (
    <div className="flex flex-col gap-5" data-testid="mapping-wizard">
      <Stepper current={step} onPick={goTo} />
      <section className="rounded-xl border border-border-subtle bg-panel shadow-xs">
        <header className="flex flex-col gap-2 border-b border-border-subtle px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-fg">
              Step {step + 1} of {STEPS.length}: {STEPS[step]}
            </h2>
            <p className="text-sm text-fg-secondary">
              {
                [
                  `Pick the ${data.companyName} account each Ledger account goes to. Ledger picked the best match already; check the ones marked to check.`,
                  'Payment terms on invoices and bills. A term with no match is made in QuickBooks the first time it is used.',
                  'Customers and vendors already in QuickBooks are matched by name, then email. The rest are made there on first send.',
                  'Open invoices and bills you brought in from your old books are already in QuickBooks. Linking them lets later payments find them. They are never sent again.',
                  'Only what is dated on or after the start date is sent. Pick how sales tax goes.',
                ][step]
              }
            </p>
          </div>
          {step === 0 || step === 2 ? (
            <Filter
              value={filter}
              onChange={setFilter}
              label={step === 0 ? 'Find an account' : 'Find a customer or vendor'}
            />
          ) : null}
        </header>
        <div className="p-4">
          {step === 0 ? (
            <div className="flex flex-col gap-3">
              <Checkbox
                checked={onlyUsed}
                onCheckedChange={(value) => setOnlyUsed(value === true)}
                label="Only accounts that have entries, plus the ones Ledger needs"
              />
              <ul className="divide-y divide-border-subtle" data-testid="map-accounts">
                {shownAccounts.map((row) => {
                  const value = accounts[row.id] ?? SKIP;
                  const suggested = row.suggestion.kind === 'match' && row.suggestion.remoteId === value;
                  return (
                    <li
                      key={row.id}
                      className="grid gap-2 py-3 sm:grid-cols-[1fr_minmax(0,22rem)] sm:items-center"
                      data-testid={`map-account-${row.number}`}
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-fg">
                          <span className="tabular-nums">{row.number}</span> {row.name}
                        </p>
                        <p className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
                          <span>{row.type}</span>
                          {row.systemKey ? <Badge tone="info">Ledger uses it</Badge> : null}
                          {suggested && row.suggestion.kind === 'match' ? (
                            <Badge tone="success">{BY_WORDS[row.suggestion.by]}</Badge>
                          ) : null}
                          {value === CREATE ? (
                            <Badge tone="warning">Made in QuickBooks when you save</Badge>
                          ) : null}
                          {value === SKIP && row.used ? (
                            <Badge tone="danger">Has entries: records using it will wait</Badge>
                          ) : null}
                        </p>
                      </div>
                      <Select
                        value={value}
                        onValueChange={(next) => setAccounts((all) => ({ ...all, [row.id]: next }))}
                        options={accountOptions}
                        aria-label={`QuickBooks account for ${row.number} ${row.name}`}
                      />
                    </li>
                  );
                })}
                {shownAccounts.length === 0 ? (
                  <li className="py-6 text-center text-sm text-fg-secondary">
                    No account matches that search.
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}
          {step === 1 ? (
            data.terms.length === 0 ? (
              <p className="text-sm text-fg-secondary">
                You have no payment terms in Ledger, so there is nothing to match.
              </p>
            ) : (
              <ul className="divide-y divide-border-subtle" data-testid="map-terms">
                {data.terms.map((row) => (
                  <li
                    key={row.id}
                    className="grid gap-2 py-3 sm:grid-cols-[1fr_minmax(0,22rem)] sm:items-center"
                  >
                    <p className="font-medium text-fg">{row.name}</p>
                    <Select
                      value={terms[row.id] ?? CREATE}
                      onValueChange={(next) => setTerms((all) => ({ ...all, [row.id]: next }))}
                      options={termOptions}
                      aria-label={`QuickBooks term for ${row.name}`}
                    />
                  </li>
                ))}
              </ul>
            )
          ) : null}
          {step === 2 ? (
            <div className="flex flex-col gap-3">
              {vendorRenamed.length > 0 ? (
                <p
                  className="rounded-lg bg-info-subtle px-3 py-2 text-sm text-fg"
                  data-testid="map-vendor-renamed"
                >
                  QuickBooks needs a name used only once across customers and vendors.{' '}
                  {plural(vendorRenamed.length, 'vendor shares', 'vendors share')} a customer&apos;s name, so{' '}
                  {vendorRenamed.length === 1 ? 'it goes' : 'they go'} as{' '}
                  {vendorRenamed
                    .slice(0, 3)
                    .map((row) => `"${row.displayName}"`)
                    .join(', ')}
                  {vendorRenamed.length > 3 ? ' and more' : ''}.
                </p>
              ) : null}
              {data.parties.length === 0 ? (
                <p className="text-sm text-fg-secondary">
                  No customers or vendors yet. Ledger makes them in QuickBooks as you send.
                </p>
              ) : (
                <ul className="divide-y divide-border-subtle" data-testid="map-parties">
                  {shownParties.slice(0, 300).map((row) => {
                    const key = `${row.kind}:${row.id}`;
                    return (
                      <li
                        key={key}
                        className="grid gap-2 py-3 sm:grid-cols-[1fr_minmax(0,22rem)] sm:items-center"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-fg">{row.name}</p>
                          <p className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
                            <span>{row.kind === 'customer' ? 'Customer' : 'Vendor'}</span>
                            {row.suggestion.kind === 'match' && parties[key] === row.suggestion.remoteId ? (
                              <Badge tone="success">{BY_WORDS[row.suggestion.by]}</Badge>
                            ) : null}
                            {row.displayName !== row.name ? (
                              <Badge tone="info">{`Goes as ${row.displayName}`}</Badge>
                            ) : null}
                          </p>
                        </div>
                        <Select
                          value={parties[key] ?? CREATE}
                          onValueChange={(next) => setParties((all) => ({ ...all, [key]: next }))}
                          options={row.kind === 'customer' ? customerOptions : vendorOptions}
                          aria-label={`QuickBooks ${row.kind} for ${row.name}`}
                        />
                      </li>
                    );
                  })}
                  {shownParties.length > 300 ? (
                    <li className="py-3 text-sm text-fg-secondary">
                      Showing 300 of {shownParties.length}. Search to find the rest; the others keep
                      Ledger&apos;s suggestion.
                    </li>
                  ) : null}
                </ul>
              )}
            </div>
          ) : null}
          {step === 3 ? (
            data.openings.length === 0 ? (
              <p className="text-sm text-fg-secondary" data-testid="map-no-openings">
                No open invoices or bills came from your old books, so there is nothing to link.
              </p>
            ) : (
              <ul className="divide-y divide-border-subtle" data-testid="map-openings">
                {data.openings.map((row) => {
                  const key = `${row.kind}:${row.id}`;
                  const remote = row.current ?? row.found;
                  return (
                    <li
                      key={key}
                      className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div>
                        <p className="font-medium text-fg">
                          {row.kind === 'invoice' ? 'Invoice' : 'Bill'} {row.number}{' '}
                          <span className="font-normal text-fg-secondary">{row.party}</span>
                        </p>
                        <p className="text-xs text-fg-muted">
                          {formatIsoDate(row.date)}, {formatCents(row.balanceCents)} open
                        </p>
                      </div>
                      {remote ? (
                        <Checkbox
                          checked={openings[key] ?? false}
                          onCheckedChange={(value) =>
                            setOpenings((all) => ({ ...all, [key]: value === true }))
                          }
                          label={`Same as ${row.kind === 'invoice' ? 'invoice' : 'bill'} ${row.number} in QuickBooks`}
                        />
                      ) : (
                        <span className="text-sm text-warning-text">
                          Not found in QuickBooks by its number
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )
          ) : null}
          {step === 4 ? (
            <div className="flex flex-col gap-4" data-testid="map-finish">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label="Start date"
                  hint="Usually the first month you have not closed. Anything before it is already in QuickBooks."
                >
                  {({ inputId }) => (
                    <IsoDatePicker
                      id={inputId}
                      value={startDate}
                      onChange={(value) => setStartDate(value ?? startDate)}
                    />
                  )}
                </Field>
                <Field
                  label="How sales tax goes to QuickBooks"
                  hint={
                    taxMode === 'item_liability'
                      ? "Each rate goes as its own line on an item that posts to that rate's tax account. QuickBooks does not work tax out again."
                      : 'Tax lines go to a Sales tax clearing account, and one journal entry per invoice moves it to the tax account.'
                  }
                >
                  {({ inputId }) => (
                    <Select
                      id={inputId}
                      value={taxMode}
                      onValueChange={(value) => setTaxMode(value as 'item_liability' | 'clearing_journal')}
                      options={[
                        { value: 'item_liability', label: 'Tax as its own line (recommended)' },
                        { value: 'clearing_journal', label: 'Through a clearing account' },
                      ]}
                    />
                  )}
                </Field>
              </div>
              <ul
                className="space-y-1.5 rounded-lg bg-muted/60 p-3 text-sm text-fg"
                data-testid="map-summary"
              >
                <li>
                  {plural(
                    Object.values(accounts).filter((value) => value !== CREATE && value !== SKIP).length,
                    'account is',
                    'accounts are',
                  )}{' '}
                  matched to QuickBooks accounts.
                </li>
                {creating > 0 ? (
                  <li>{plural(creating, 'account is', 'accounts are')} made in QuickBooks when you save.</li>
                ) : null}
                {leftOut > 0 ? (
                  <li className="text-warning-text">
                    {plural(leftOut, 'account with entries is', 'accounts with entries are')} left out.
                    Records using {leftOut === 1 ? 'it' : 'them'} wait until matched.
                  </li>
                ) : null}
                <li>
                  {plural(
                    Object.values(parties).filter((value) => value !== CREATE).length,
                    'customer or vendor is',
                    'customers and vendors are',
                  )}{' '}
                  matched; the rest are made on first send.
                </li>
                <li>
                  Everything dated on or after {formatIsoDate(startDate)} goes to QuickBooks right after you
                  save.
                </li>
              </ul>
            </div>
          ) : null}
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle px-4 py-3">
          <Button
            variant="ghost"
            onClick={() => (step === 0 ? leave('/settings/accounting') : goTo(step - 1))}
          >
            {step === 0 ? 'Cancel' : 'Back'}
          </Button>
          {step < STEPS.length - 1 ? (
            <Button onClick={() => goTo(step + 1)} data-testid="map-next">
              Next: {STEPS[step + 1]}
            </Button>
          ) : (
            <Button onClick={save} data-testid="map-save">
              Save and start sending
            </Button>
          )}
        </footer>
      </section>
      {guard}
    </div>
  );
}
