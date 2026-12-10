import 'server-only';
/**
 * Settings, Accounting tool (docs/ledger/SPEC.md 6, 8). Not connected: what connecting means, in
 * plain words (someone from the shop signs in to QuickBooks; Ledger cannot do it for them), what
 * goes and what stays, and one button. Connected: the status, what needs a person (problems,
 * changes made in QuickBooks, records made there), the totals check per month, send again, the
 * start date and tax approach, what went lately and what was kept as it is in QuickBooks.
 */
import Link from 'next/link';
import { AlertTriangle, ArrowRight, Check, CircleDot, Link2, LogIn, ShieldCheck } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { Badge } from '@/components/ui';
import type { AccountingPage, ConflictRow, VersionView } from '@/server/domain/sync-reads';
import { formatCents } from '@/lib/money';
import { formatIsoDate } from '@/lib/dates';
import {
  ConflictActions,
  MadeActions,
  ParityMonths,
  SendAgainButton,
  SendAgainRange,
  StartFresh,
  SyncSettingsForm,
  SyncToolbar,
} from './accounting-client';

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : 'never';
const START = '/api/v1/oauth/qbo/start';

const STATUS: Readonly<
  Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }>
> = {
  connected: { label: 'Connected', tone: 'success' },
  paused: { label: 'Paused', tone: 'warning' },
  needs_reconnect: { label: 'Needs a new sign in', tone: 'danger' },
  disconnected: { label: 'Disconnected', tone: 'neutral' },
  never: { label: 'Not connected', tone: 'neutral' },
};

function Flash({
  flash,
}: {
  readonly flash: { readonly connected?: string; readonly error?: string; readonly different?: string };
}) {
  if (flash.error)
    return (
      <div
        role="alert"
        className="flex items-start gap-2 rounded-xl border border-danger/40 bg-danger-subtle px-4 py-3 text-sm text-danger-text"
        data-testid="sync-flash-error"
      >
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
        {flash.error}
      </div>
    );
  if (flash.connected)
    return (
      <div
        role="status"
        className="flex items-start gap-2 rounded-xl border border-success/40 bg-success-subtle px-4 py-3 text-sm text-fg"
        data-testid="sync-flash-connected"
      >
        <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success-text" />
        {flash.connected === 'resumed'
          ? 'QuickBooks is connected again. Ledger picks up where it left off; anything posted meanwhile is in line.'
          : 'QuickBooks is connected. Next, match your accounts so Ledger knows where each amount goes.'}
      </div>
    );
  return null;
}

function NotConnected({ page, canManage }: { readonly page: AccountingPage; readonly canManage: boolean }) {
  const ready = page.readiness.ready;
  return (
    <div className="flex flex-col gap-5" data-testid="sync-not-connected">
      <Panel>
        <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <span className="inline-flex size-9 items-center justify-center rounded-lg bg-success-subtle text-success-text">
                <Link2 aria-hidden className="size-5" />
              </span>
              <Badge tone="neutral">QuickBooks Online</Badge>
            </div>
            <h2 className="text-xl font-semibold text-fg">Send your books to QuickBooks</h2>
            <p className="text-base text-fg-secondary">
              Every invoice, payment, bill and expense you post in Ledger goes to QuickBooks on its own, with
              the same amount in the same account. QuickBooks stays your official books, so your accountant
              keeps working there.
            </p>
            <div
              className="rounded-xl border border-warning/40 bg-warning-subtle px-4 py-3 text-sm text-fg"
              data-testid="sync-signin-note"
            >
              <p className="flex items-center gap-2 font-semibold">
                <LogIn aria-hidden className="size-4" /> Connecting needs someone from your shop to sign in to
                QuickBooks.
              </p>
              <p className="mt-1 text-fg-secondary">
                Ledger cannot connect it for you. The button opens the QuickBooks sign in page; whoever can
                sign in to your QuickBooks company signs in there, picks the company and says yes. Ledger
                never sees the password.
              </p>
            </div>
            <ol className="grid gap-3 sm:grid-cols-3" aria-label="Three steps">
              {[
                ['Sign in to QuickBooks', 'At Intuit, pick your company and allow Ledger.'],
                ['Match your accounts', 'Ledger suggests a QuickBooks account for each of yours.'],
                ['Pick a start date', 'Only what is dated on or after it is sent.'],
              ].map(([title, text], index) => (
                <li key={title} className="rounded-lg border border-border-subtle p-3">
                  <span className="text-xs font-semibold text-fg-muted">Step {index + 1}</span>
                  <p className="font-medium text-fg">{title}</p>
                  <p className="text-sm text-fg-secondary">{text}</p>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap items-center gap-3">
              {canManage && ready ? (
                <a
                  href={START}
                  className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-primary-fg hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-focus"
                  data-testid="sync-connect"
                >
                  <LogIn aria-hidden className="size-4" /> Connect QuickBooks
                </a>
              ) : (
                <span
                  aria-disabled
                  className="inline-flex h-10 cursor-not-allowed items-center gap-2 rounded-md bg-muted px-4 text-sm font-semibold text-fg-muted"
                  data-testid="sync-connect-disabled"
                >
                  <LogIn aria-hidden className="size-4" /> Connect QuickBooks
                </span>
              )}
              {!canManage ? (
                <p className="text-sm text-fg-secondary">Only an owner or admin connects QuickBooks.</p>
              ) : null}
            </div>
            {!ready ? (
              <p className="text-sm text-fg-secondary" data-testid="sync-server-not-ready">
                This KitStak server is not set up to talk to QuickBooks yet. Whoever runs KitStak adds{' '}
                {page.readiness.missing.join(', ')}. Until then Ledger works on its own, and you can bring in
                QuickBooks export files on Import.
              </p>
            ) : null}
          </div>
          <div className="flex flex-col gap-4 rounded-xl bg-muted/60 p-4">
            <div>
              <h3 className="text-sm font-semibold text-fg">What goes to QuickBooks</h3>
              <ul className="mt-2 space-y-1.5 text-sm text-fg-secondary">
                {[
                  'Invoices, credit notes, payments and deposits',
                  'Bills, vendor credits and bill payments',
                  'Card expenses, money paid back to people, transfers',
                  'Journal entries, accruals and payroll entries',
                  'Customers, vendors, items and terms, made there when missing',
                ].map((text) => (
                  <li key={text} className="flex gap-2">
                    <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success-text" />
                    {text}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-fg">What stays in Ledger</h3>
              <ul className="mt-2 space-y-1.5 text-sm text-fg-secondary">
                {[
                  'Bank matches and reconciliations: QuickBooks does not let other apps mark items cleared',
                  'Opening balances and old open invoices: they are already in QuickBooks',
                  'Anything dated before your start date',
                ].map((text) => (
                  <li key={text} className="flex gap-2">
                    <CircleDot aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
                    {text}
                  </li>
                ))}
              </ul>
            </div>
            <p className="flex items-start gap-2 text-xs text-fg-muted">
              <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" /> The QuickBooks sign in is locked
              with a key on the server and never reaches a browser.
            </p>
          </div>
        </div>
      </Panel>
      {page.status === 'disconnected' && page.companyName ? (
        <Panel title="Connected before">
          <p className="text-sm text-fg-secondary">
            Ledger was connected to <strong className="text-fg">{page.companyName}</strong>. Your matches are
            kept: connect the same company again and Ledger picks up where it left off.
          </p>
        </Panel>
      ) : null}
    </div>
  );
}

function Tile({
  label,
  value,
  tone,
  href,
  testId,
}: {
  readonly label: string;
  readonly value: number;
  readonly tone?: 'danger' | 'warning' | 'info';
  readonly href?: string;
  readonly testId: string;
}) {
  const color =
    value > 0 && tone === 'danger'
      ? 'text-danger-text'
      : value > 0 && tone === 'warning'
        ? 'text-warning-text'
        : 'text-fg';
  const body = (
    <>
      <span className="block text-xs text-fg-muted">{label}</span>
      <span className={`block text-2xl font-semibold tabular-nums ${color}`}>{value}</span>
    </>
  );
  return href && value > 0 ? (
    <a
      href={href}
      className="block rounded-lg border border-border-subtle px-3 py-2 hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
      data-testid={testId}
    >
      {body}
    </a>
  ) : (
    <div className="rounded-lg border border-border-subtle px-3 py-2" data-testid={testId}>
      {body}
    </div>
  );
}

function Version({
  title,
  version,
  testId,
}: {
  readonly title: string;
  readonly version: VersionView | null;
  readonly testId: string;
}) {
  return (
    <div className="min-w-0 rounded-lg border border-border-subtle p-3" data-testid={testId}>
      <p className="text-xs font-semibold tracking-wide text-fg-muted uppercase">{title}</p>
      {version ? (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-fg-muted">Date</dt>
          <dd className="text-fg">{version.date ? formatIsoDate(version.date) : 'None'}</dd>
          <dt className="text-fg-muted">Who</dt>
          <dd className="truncate text-fg">{version.party ?? 'None'}</dd>
          {version.totalCents !== null ? (
            <>
              <dt className="text-fg-muted">Total</dt>
              <dd className="font-semibold text-fg tabular-nums">{formatCents(version.totalCents)}</dd>
            </>
          ) : null}
          {version.lines.length > 0 ? (
            <>
              <dt className="text-fg-muted">Lines</dt>
              <dd>
                <ul className="space-y-0.5">
                  {version.lines.slice(0, 8).map((line, index) => (
                    <li key={`${line.text}-${index}`} className="flex justify-between gap-3">
                      <span className="truncate text-fg-secondary">{line.text}</span>
                      <span className="tabular-nums text-fg">{formatCents(line.cents)}</span>
                    </li>
                  ))}
                  {version.lines.length > 8 ? (
                    <li className="text-xs text-fg-muted">and {version.lines.length - 8} more</li>
                  ) : null}
                </ul>
              </dd>
            </>
          ) : null}
        </dl>
      ) : (
        <p className="mt-2 text-sm text-fg-secondary">Deleted or voided in QuickBooks.</p>
      )}
    </div>
  );
}

function Conflict({ row, canManage }: { readonly row: ConflictRow; readonly canManage: boolean }) {
  return (
    <li className="flex flex-col gap-3 py-4" data-testid="sync-conflict">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-fg">
          {row.href ? (
            <Link href={row.href} className="hover:underline">
              {row.what} {row.label}
            </Link>
          ) : (
            `${row.what} ${row.label}`
          )}{' '}
          <span className="text-sm font-normal text-fg-secondary">
            {row.kind === 'deleted_in_remote'
              ? 'was deleted or voided in QuickBooks'
              : 'was changed in QuickBooks after Ledger sent it'}
          </span>
        </p>
        <span className="text-xs text-fg-muted">Seen {when(row.seenAt)}</span>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Version title="In Ledger" version={row.ledger} testId="conflict-ledger" />
        <Version title="In QuickBooks" version={row.remote} testId="conflict-remote" />
      </div>
      {canManage ? (
        <ConflictActions id={row.id} label={row.label} deleted={row.kind === 'deleted_in_remote'} />
      ) : null}
    </li>
  );
}

function Connected({
  page,
  canManage,
  canCheck,
  isOwner,
  focusMonth,
}: {
  readonly page: AccountingPage;
  readonly canManage: boolean;
  readonly canCheck: boolean;
  readonly isOwner: boolean;
  readonly focusMonth: string | null;
}) {
  const status = STATUS[page.status] ?? STATUS.never!;
  const mapped = page.mappedAt !== null;
  return (
    <div className="flex flex-col gap-5" data-testid="sync-connected">
      {page.status === 'needs_reconnect' ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/40 bg-danger-subtle px-4 py-3"
          data-testid="sync-reconnect"
        >
          <p className="text-sm text-fg">
            <strong>QuickBooks asked to sign in again.</strong> Nothing is sent until someone who can sign in
            to {page.companyName ?? 'your company'} connects it again. Records keep waiting in line.
          </p>
          {canManage ? (
            <a
              href={START}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-3 text-sm font-semibold text-primary-fg hover:bg-primary-hover"
              data-testid="sync-reconnect-button"
            >
              <LogIn aria-hidden className="size-4" /> Sign in to QuickBooks again
            </a>
          ) : null}
        </div>
      ) : null}
      {page.pendingCompanyName ? (
        <Panel title="A different QuickBooks company">
          <StartFresh companyName={page.pendingCompanyName} current={page.companyName} isOwner={isOwner} />
        </Panel>
      ) : null}
      <Panel>
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold text-fg" data-testid="sync-company">
                  {page.companyName ?? 'QuickBooks company'}
                </h2>
                <Badge tone={status.tone}>{status.label}</Badge>
                {page.readiness.environment === 'sandbox' ? <Badge tone="info">Sandbox company</Badge> : null}
              </div>
              <p className="mt-1 text-sm text-fg-secondary">
                {page.startDate ? `Sends what is dated on or after ${formatIsoDate(page.startDate)}. ` : ''}
                Last sent {when(page.lastOkAt)}. Last looked for changes there {when(page.cdcCheckedAt)}.
              </p>
              {page.lastError && page.status !== 'connected' ? (
                <p className="mt-1 text-sm text-danger-text">{page.lastError}</p>
              ) : null}
            </div>
            <SyncToolbar status={page.status} canManage={canManage} mapped={mapped} />
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Tile label="Waiting to go" value={page.counts.waiting} testId="sync-count-waiting" />
            <Tile label="In QuickBooks" value={page.counts.synced} testId="sync-count-synced" />
            <Tile
              label="Did not go"
              value={page.counts.parked}
              tone="danger"
              href="#problems"
              testId="sync-count-parked"
            />
            <Tile
              label="Trying again"
              value={page.counts.retrying}
              tone="warning"
              href="#problems"
              testId="sync-count-retrying"
            />
            <Tile
              label="Changed in QuickBooks"
              value={page.counts.conflicts}
              tone="warning"
              href="#conflicts"
              testId="sync-count-conflicts"
            />
            <Tile
              label="Made in QuickBooks"
              value={page.counts.made}
              tone="info"
              href="#made"
              testId="sync-count-made"
            />
          </div>
        </div>
      </Panel>
      {!mapped ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning-subtle px-4 py-4"
          data-testid="sync-match-first"
        >
          <div>
            <p className="font-semibold text-fg">Match your accounts before anything is sent</p>
            <p className="text-sm text-fg-secondary">
              Ledger needs to know which QuickBooks account each of yours goes to. It suggests every match;
              you check them and pick a start date.
            </p>
          </div>
          {canManage ? (
            <ButtonLink
              href="/settings/accounting/map"
              icon={<ArrowRight aria-hidden className="size-4" />}
              testId="sync-open-map"
            >
              Match accounts
            </ButtonLink>
          ) : null}
        </div>
      ) : null}
      <section id="problems" className="scroll-mt-20">
        <Panel title={`Did not go through${page.problems.length > 0 ? ` (${page.problems.length})` : ''}`}>
          {page.problems.length === 0 ? (
            <p className="text-sm text-fg-secondary" data-testid="sync-no-problems">
              Nothing is stuck. When QuickBooks refuses something, Ledger tries again after 1, 5, 15 and 60
              minutes, then every 6 hours. After 8 tries it stops and shows here with what QuickBooks said.
            </p>
          ) : (
            <ul className="divide-y divide-border-subtle" data-testid="sync-problems">
              {page.problems.map((row) => (
                <li
                  key={`${row.localType}:${row.localId}`}
                  className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-fg">
                      {row.href ? (
                        <Link href={row.href} className="hover:underline">
                          {row.what} {row.label}
                        </Link>
                      ) : (
                        `${row.what} ${row.label}`
                      )}
                      {row.date ? (
                        <span className="ml-2 text-sm font-normal text-fg-muted">
                          {formatIsoDate(row.date)}
                        </span>
                      ) : null}
                    </p>
                    <p className="text-sm text-fg-secondary">{row.error}</p>
                    <p className="text-xs text-fg-muted">
                      {row.parked
                        ? `Stopped after ${plural(row.attempts, 'try', 'tries')}.`
                        : `Tried ${plural(row.attempts, 'time', 'times')}. Next try ${when(row.nextTryAt)}.`}
                    </p>
                  </div>
                  {canManage ? (
                    <SendAgainButton localType={row.localType} localId={row.localId} label={row.label} />
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </section>
      <section id="conflicts" className="scroll-mt-20">
        <Panel
          title={`Changed in QuickBooks${page.conflicts.length > 0 ? ` (${page.conflicts.length})` : ''}`}
        >
          {page.conflicts.length === 0 ? (
            <p className="text-sm text-fg-secondary">
              Ledger owns what it sends. If someone changes or deletes one of those in QuickBooks, Ledger does
              not overwrite it: it shows both versions here and you pick.
            </p>
          ) : (
            <ul className="divide-y divide-border-subtle" data-testid="sync-conflicts">
              {page.conflicts.map((row) => (
                <Conflict key={row.id} row={row} canManage={canManage} />
              ))}
            </ul>
          )}
        </Panel>
      </section>
      <section id="made" className="scroll-mt-20">
        <Panel
          title={`Made in QuickBooks, not in Ledger${page.made.length > 0 ? ` (${page.made.length})` : ''}`}
        >
          {page.made.length === 0 ? (
            <p className="text-sm text-fg-secondary">
              Invoices, bills, payments and expenses someone enters straight in QuickBooks after the start
              date show here. Bring them into Ledger so your bank matching stays whole, or ignore them.
            </p>
          ) : (
            <ul className="divide-y divide-border-subtle" data-testid="sync-made">
              {page.made.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="font-medium text-fg">{row.label}</p>
                    <p className="text-sm text-fg-secondary">
                      {row.date ? formatIsoDate(row.date) : 'No date'}
                      {row.amountCents !== null ? `, ${formatCents(row.amountCents)}` : ''}
                    </p>
                  </div>
                  {canManage ? <MadeActions id={row.id} label={row.label} /> : null}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </section>
      <section id="totals" className="scroll-mt-20">
        <Panel title="Do the totals match QuickBooks?">
          <p className="mb-3 text-sm text-fg-secondary">
            Ledger asks QuickBooks for its trial balance and compares each matched account for the month. It
            must match to the cent before the month can close.
          </p>
          {mapped ? (
            <ParityMonths
              months={page.months}
              canCheck={canCheck && page.status !== 'disconnected'}
              focusMonth={focusMonth}
            />
          ) : (
            <p className="text-sm text-fg-muted">Match accounts first.</p>
          )}
        </Panel>
      </section>
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Send again">
          {mapped && canManage ? (
            <SendAgainRange months={page.months.map((row) => row.month)} startDate={page.startDate} />
          ) : (
            <p className="text-sm text-fg-muted">
              {mapped ? 'Only an owner or admin sends again.' : 'Match accounts first.'}
            </p>
          )}
        </Panel>
        <Panel
          title="Start date and sales tax"
          action={
            mapped && canManage ? (
              <Link
                href="/settings/accounting/map"
                className="text-sm font-medium text-fg-link hover:underline"
                data-testid="sync-edit-map"
              >
                Edit matches
              </Link>
            ) : null
          }
        >
          <SyncSettingsForm
            startDate={page.startDate ?? new Date().toISOString().slice(0, 10)}
            taxMode={page.taxMode}
            canManage={canManage}
          />
        </Panel>
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Sent lately">
          {page.sent.length === 0 ? (
            <p className="text-sm text-fg-secondary">Nothing sent yet.</p>
          ) : (
            <ul className="divide-y divide-border-subtle text-sm" data-testid="sync-sent">
              {page.sent.map((row, index) => (
                <li key={`${row.label}-${index}`} className="flex justify-between gap-3 py-2">
                  <span className="min-w-0 truncate">
                    {row.href ? (
                      <Link href={row.href} className="text-fg hover:underline">
                        {row.what} {row.label}
                      </Link>
                    ) : (
                      `${row.what} ${row.label}`
                    )}
                  </span>
                  <span className="shrink-0 text-fg-muted">{when(row.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Kept as it is in QuickBooks">
          {page.stopped.length === 0 ? (
            <p className="text-sm text-fg-secondary">
              Records you chose to keep as they are in QuickBooks are listed here and on the close checklist.
            </p>
          ) : (
            <ul className="divide-y divide-border-subtle text-sm" data-testid="sync-stopped">
              {page.stopped.map((row, index) => (
                <li key={`${row.label}-${index}`} className="py-2">
                  <p className="text-fg">
                    {row.what} {row.label}{' '}
                    <span className="text-fg-muted">{row.date ? formatIsoDate(row.date) : ''}</span>
                  </p>
                  {row.note ? <p className="text-fg-secondary">{row.note}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      {page.runs.length > 0 ? (
        <Panel title="Recent runs">
          <ul className="grid gap-2 text-sm sm:grid-cols-2" data-testid="sync-runs">
            {page.runs.map((run) => (
              <li key={run.at} className="flex justify-between rounded-lg bg-muted/50 px-3 py-1.5">
                <span className="text-fg-secondary">{when(run.at)}</span>
                <span className="tabular-nums text-fg">
                  {run.pushed} sent{run.failed > 0 ? `, ${run.failed} did not go` : ''}
                  {run.skipped > 0 ? `, ${run.skipped} unchanged` : ''}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}

export function AccountingView({
  page,
  canManage,
  canCheck,
  isOwner,
  flash,
  focusMonth,
}: {
  readonly page: AccountingPage;
  readonly canManage: boolean;
  readonly canCheck: boolean;
  readonly isOwner: boolean;
  readonly flash: { readonly connected?: string; readonly error?: string; readonly different?: string };
  readonly focusMonth: string | null;
}) {
  const live = page.status === 'connected' || page.status === 'paused' || page.status === 'needs_reconnect';
  return (
    <div className="flex flex-col gap-5">
      <Flash flash={flash} />
      {live ? (
        <Connected
          page={page}
          canManage={canManage}
          canCheck={canCheck}
          isOwner={isOwner}
          focusMonth={focusMonth}
        />
      ) : (
        <NotConnected page={page} canManage={canManage} />
      )}
    </div>
  );
}
