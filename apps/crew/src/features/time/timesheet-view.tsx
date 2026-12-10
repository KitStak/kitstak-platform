'use client';
/**
 * The timesheet (docs/crew/SPEC.md 6.1 `/time`): one site and week, a row per person with daily hours,
 * regular, overtime, double time and the "Needs a fix" chips, with totals. One main action at a time:
 * fix what blocks the week, then Approve the week (warnings ticked "OK as is"), and once approved the
 * week shows a lock and payroll can Reopen it with a reason. On a phone each person is a card.
 */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Lock,
  LockOpen,
  Moon,
  TriangleAlert,
  Wrench,
} from 'lucide-react';
import { Teach } from '@/components/crew/teach';
import { ButtonLink } from '@/components/crew/button-link';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Select,
  Textarea,
  ToggleGroup,
  toast,
} from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { approveWeekAction, reopenWeekAction } from '@/server/actions/time';
import type { SheetIssue, SheetRow, TimesheetDto } from '@/server/domain/approvals';
import { useRun } from '@/features/people/bits';
import { addDays, formatDate, formatWhen } from '@/lib/dates';
import { hours100Text } from '@/lib/time/hours';
import { routes } from '@/lib/routes';

const DAY = (date: string, style: 'short' | 'narrow' = 'short') =>
  new Intl.DateTimeFormat('en-US', { weekday: style, timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
const DATE_NUM = (date: string) => Number(date.slice(8, 10));

function href(
  sheet: TimesheetDto,
  change: { site?: string; week?: string; only?: string | null; agency?: string | null },
  current: { only: string | null; agency: string | null },
): string {
  const query = new URLSearchParams();
  const site = change.site ?? sheet.site?.id;
  if (site) query.set('site', site);
  query.set('week', change.week ?? sheet.weekStart);
  const only = change.only === undefined ? current.only : change.only;
  const agency = change.agency === undefined ? current.agency : change.agency;
  if (only) query.set('only', only);
  if (agency) query.set('agency', agency);
  return `/time?${query.toString()}`;
}

function Toolbar({
  sheet,
  only,
  agency,
}: {
  readonly sheet: TimesheetDto;
  readonly only: string | null;
  readonly agency: string | null;
}) {
  const router = useRouter();
  const current = { only, agency };
  const thisWeekStart = sheet.weekDates.includes(sheet.today);
  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex flex-wrap items-center gap-2">
        {sheet.sites.length > 1 ? (
          <div className="w-full sm:w-56">
            <Select
              aria-label="Site"
              value={sheet.site?.id}
              onValueChange={(value) => router.push(href(sheet, { site: value }, current))}
              options={sheet.sites.map((site) => ({ value: site.id, label: site.name }))}
              data-testid="time-site"
            />
          </div>
        ) : null}
        <div className="flex items-center gap-1">
          <Link
            href={href(sheet, { week: addDays(sheet.weekStart, -7) }, current)}
            className="inline-flex size-9 items-center justify-center rounded-lg border border-border-input bg-panel hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2"
            aria-label="Last week"
            data-testid="time-prev-week"
          >
            <ChevronLeft aria-hidden className="size-4" />
          </Link>
          <p
            className="min-w-44 px-2 text-center text-sm font-semibold text-fg tabular-nums"
            data-testid="time-week-label"
          >
            {formatDate(sheet.weekStart).replace(/, \d{4}$/, '')} to {formatDate(addDays(sheet.weekStart, 6))}
          </p>
          <Link
            href={href(sheet, { week: addDays(sheet.weekStart, 7) }, current)}
            className="inline-flex size-9 items-center justify-center rounded-lg border border-border-input bg-panel hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2"
            aria-label="Next week"
            data-testid="time-next-week"
          >
            <ChevronRight aria-hidden className="size-4" />
          </Link>
          {!thisWeekStart ? (
            <Link
              href={href(sheet, { week: sheet.today }, current)}
              className="ml-1 text-sm font-medium text-fg-link hover:underline"
            >
              This week
            </Link>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          label="Show"
          value={only ?? 'all'}
          onValueChange={(value) =>
            router.push(href(sheet, { only: value === 'all' ? null : value }, current))
          }
          options={[
            { value: 'all', label: 'Everyone' },
            { value: 'fixes', label: 'Needs a look' },
            { value: 'temps', label: 'Temps' },
          ]}
        />
        {sheet.agencies.length > 0 ? (
          <div className="w-full sm:w-48">
            <Select
              aria-label="Agency"
              value={agency ?? 'all'}
              onValueChange={(value) =>
                router.push(href(sheet, { agency: value === 'all' ? null : value }, current))
              }
              options={[
                { value: 'all', label: 'Every agency' },
                ...sheet.agencies.map((entry) => ({ value: entry.id, label: entry.name })),
              ]}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Stay on the week that was just approved or reopened (the page with no week opens the default week). */
const weekHref = (sheet: TimesheetDto) => `/time?site=${sheet.site?.id ?? ''}&week=${sheet.weekStart}`;

function ApproveDialog({
  sheet,
  open,
  onClose,
}: {
  readonly sheet: TimesheetDto;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const { run, pending } = useRun();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const key = (issue: SheetIssue) => `${issue.personId}|${issue.workDate}`;
  const allTicked = sheet.warnings.every((issue) => ticked.has(key(issue)));
  const approve = async () => {
    if (!sheet.site) return;
    const done = await run(
      'approve',
      () =>
        approveWeekAction({
          siteId: sheet.site!.id,
          weekStart: sheet.weekStart,
          accepted: sheet.warnings
            .filter((issue) => ticked.has(key(issue)))
            .map((issue) => ({ personId: issue.personId, workDate: issue.workDate })),
          hoursHash: sheet.hoursHash,
        }),
      { failure: 'The week was not approved', refresh: false },
    );
    if (done) {
      router.replace(weekHref(sheet));
      router.refresh();
      toast.success(
        'Week approved',
        `${hours100Text(done.hours100)} hours for ${done.people} ${done.people === 1 ? 'person' : 'people'}. It is locked and ready for payroll.`,
      );
      onClose();
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent size="lg" data-testid="approve-dialog">
        <DialogHeader
          title={`Approve ${sheet.site?.name ?? 'this site'}, week of ${formatDate(sheet.weekStart)}`}
          description="Approving locks every punch of this week so payroll gets exactly what you saw. Payroll can reopen it if something is wrong."
        />
        <DialogBody className="flex flex-col gap-4">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ['People', String(sheet.totals.people)],
              ['Regular', hours100Text(sheet.totals.regular100)],
              ['Overtime', hours100Text(sheet.totals.overtime100)],
              ['Total hours', hours100Text(sheet.totals.total100)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg bg-sunken px-3 py-2">
                <dt className="text-xs text-fg-secondary">{label}</dt>
                <dd className="text-lg font-semibold text-fg tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {sheet.hiddenByFilter > 0 ? (
            <p className="text-xs text-fg-secondary">
              Approving covers everyone at this site, including the {sheet.hiddenByFilter} hidden by your
              filter.
            </p>
          ) : null}
          {sheet.warnings.length > 0 ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-fg">Check these, then tick OK as is</p>
                <Button
                  size="sm"
                  variant="tertiary"
                  onClick={() => setTicked(allTicked ? new Set() : new Set(sheet.warnings.map(key)))}
                  data-testid="approve-tick-all"
                >
                  {allTicked ? 'Untick all' : 'Tick all'}
                </Button>
              </div>
              <ul className="flex max-h-72 flex-col divide-y divide-border-subtle overflow-y-auto rounded-lg border border-border-subtle">
                {sheet.warnings.map((issue) => (
                  <li key={key(issue)} className="flex items-start gap-3 px-3 py-2">
                    <Checkbox
                      label={
                        <span>
                          <span className="font-medium text-fg">{issue.name}</span>{' '}
                          <span className="text-fg-secondary">{formatDate(issue.workDate)}</span>
                        </span>
                      }
                      description={issue.labels.join(', ')}
                      checked={ticked.has(key(issue))}
                      onCheckedChange={(on) => {
                        const next = new Set(ticked);
                        if (on === true) next.add(key(issue));
                        else next.delete(key(issue));
                        setTicked(next);
                      }}
                    />
                    <Link
                      href={routes.timePerson(issue.personId, issue.workDate)}
                      className="ml-auto shrink-0 text-xs font-medium text-fg-link hover:underline"
                    >
                      Open
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="flex items-center gap-2 text-sm text-fg-secondary">
              <CheckCircle2 aria-hidden className="size-4 text-success-text" />
              No warnings. Every time card adds up.
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={pending === 'approve'}
            disabled={!allTicked}
            leadingIcon={<Lock aria-hidden />}
            onClick={() => void approve()}
            data-testid="approve-confirm"
          >
            Approve and lock the week
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReopenDialog({
  sheet,
  open,
  onClose,
}: {
  readonly sheet: TimesheetDto;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const { run, pending, fields } = useRun();
  const [reason, setReason] = useState('');
  const reopen = async () => {
    if (!sheet.site) return;
    const done = await run(
      'reopen',
      () => reopenWeekAction({ siteId: sheet.site!.id, weekStart: sheet.weekStart, reason }),
      { failure: 'The week was not reopened', refresh: false },
    );
    if (done) {
      router.replace(weekHref(sheet));
      router.refresh();
      toast.success('Week reopened', done.message);
      setReason('');
      onClose();
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent size="md" data-testid="reopen-dialog">
        <DialogHeader
          title="Reopen this week"
          description="Reopening unlocks the punches so a supervisor can fix them. The week must be approved again before the next export."
        />
        <DialogBody className="flex flex-col gap-3">
          {sheet.lastExport ? (
            <p className="flex items-start gap-2 rounded-lg bg-warning-subtle px-3 py-2 text-sm text-warning-text">
              <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
              This week was sent to payroll on {formatWhen(sheet.lastExport.exportedAt, sheet.site?.timezone)}
              . You will need a new export, and payroll must replace the old file.
            </p>
          ) : null}
          <Field
            label="Why are you reopening it?"
            required
            hint="Everyone who looks at this week later sees your reason."
            error={fields.reason ?? null}
          >
            {({ inputId, invalid }) => (
              <Textarea
                id={inputId}
                invalid={invalid}
                rows={3}
                maxLength={500}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                data-testid="reopen-reason"
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={pending === 'reopen'}
            disabled={reason.trim().length < 3}
            leadingIcon={<LockOpen aria-hidden />}
            onClick={() => void reopen()}
            data-testid="reopen-confirm"
          >
            Reopen the week
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StatusBanner({
  sheet,
  onApprove,
  onReopen,
}: {
  readonly sheet: TimesheetDto;
  readonly onApprove: () => void;
  readonly onReopen: () => void;
}) {
  const tz = sheet.site?.timezone;
  const box =
    'flex flex-col gap-3 rounded-xl border px-4 py-4 sm:flex-row sm:items-center sm:justify-between';
  if (sheet.state === 'approved' && sheet.approval) {
    const exported = sheet.lastExport;
    return (
      <section
        className={cn(box, 'border-border-subtle bg-sunken')}
        data-testid="time-status"
        data-state="approved"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-info-subtle text-info-text">
            <Lock aria-hidden className="size-5" />
          </span>
          <div>
            <p className="text-base font-semibold text-fg">Approved and locked</p>
            <p className="text-sm text-fg-secondary">
              {sheet.approval.approvedBy} approved it on {formatWhen(sheet.approval.approvedAt, tz)}.
              {exported
                ? exported.changedSince
                  ? ` It changed after ${exported.exportedBy} sent it to payroll on ${formatWhen(exported.exportedAt, tz)}. Send a new export.`
                  : ` ${exported.exportedBy} sent it to payroll on ${formatWhen(exported.exportedAt, tz)}.`
                : sheet.can.export
                  ? ' It has not been sent to payroll yet.'
                  : ''}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {sheet.can.export && (!exported || exported.changedSince) ? (
            <ButtonLink
              href={routes.timeExport()}
              icon={<Download aria-hidden className="size-4" />}
              testId="time-go-export"
            >
              Send to payroll
            </ButtonLink>
          ) : null}
          {sheet.can.reopen ? (
            <Button
              variant="secondary"
              leadingIcon={<LockOpen aria-hidden />}
              onClick={onReopen}
              data-testid="time-reopen"
            >
              Reopen
            </Button>
          ) : null}
        </div>
      </section>
    );
  }
  const reopened = sheet.approval?.status === 'reopened' ? sheet.approval : null;
  const reopenedNote = reopened ? (
    <p className="mt-1 text-xs text-fg-secondary" data-testid="time-reopened-note">
      Reopened by {reopened.reopenedBy} on {formatWhen(reopened.reopenedAt, tz)}: {reopened.reopenReason}
    </p>
  ) : null;
  if (sheet.state === 'blocked') {
    return (
      <section
        className={cn(box, 'border-warning/45 bg-warning-subtle')}
        data-testid="time-status"
        data-state="blocked"
      >
        <div className="flex items-start gap-3">
          <TriangleAlert aria-hidden className="mt-0.5 size-6 shrink-0 text-warning-text" />
          <div>
            <p className="text-base font-semibold text-fg">
              {sheet.blockers.length === 1
                ? 'One time card needs a fix before you can approve'
                : `${sheet.blockers.length} time cards need a fix before you can approve`}
            </p>
            <ul className="mt-1 flex flex-col gap-0.5 text-sm text-fg-secondary">
              {sheet.blockers.slice(0, 4).map((issue) => (
                <li key={`${issue.personId}${issue.workDate}`}>
                  <Link
                    href={routes.timePerson(issue.personId, issue.workDate)}
                    className="font-medium text-fg-link hover:underline"
                  >
                    {issue.name}
                  </Link>
                  , {formatDate(issue.workDate)}: {issue.labels.join(', ')}
                </li>
              ))}
              {sheet.blockers.length > 4 ? <li>And {sheet.blockers.length - 4} more.</li> : null}
            </ul>
            {reopenedNote}
          </div>
        </div>
        {sheet.can.fix ? (
          <ButtonLink
            href={routes.timePerson(sheet.blockers[0]!.personId, sheet.blockers[0]!.workDate)}
            icon={<Wrench aria-hidden className="size-4" />}
            testId="time-fix-first"
          >
            Fix the first one
          </ButtonLink>
        ) : null}
      </section>
    );
  }
  if (sheet.state === 'not_over') {
    return (
      <section
        className={cn(box, 'border-border-subtle bg-panel')}
        data-testid="time-status"
        data-state="not_over"
      >
        <div className="flex items-start gap-3">
          <CalendarClock aria-hidden className="mt-0.5 size-6 shrink-0 text-icon" />
          <div>
            <p className="text-base font-semibold text-fg">This week is still going</p>
            <p className="text-sm text-fg-secondary">
              You can approve it on {formatDate(addDays(sheet.weekStart, 7))}, once the last shift is done.{' '}
              {sheet.blockers.length > 0
                ? `Fix the ${sheet.blockers.length === 1 ? 'one card' : `${sheet.blockers.length} cards`} in amber now so it goes fast.`
                : 'Nothing needs a fix so far.'}
            </p>
            {reopenedNote}
          </div>
        </div>
      </section>
    );
  }
  if (sheet.state === 'ready') {
    return (
      <section
        className={cn(box, 'border-success/40 bg-success-subtle')}
        data-testid="time-status"
        data-state="ready"
      >
        <div className="flex items-start gap-3">
          <CheckCircle2 aria-hidden className="mt-0.5 size-6 shrink-0 text-success-text" />
          <div>
            <p className="text-base font-semibold text-fg">Ready to approve</p>
            <p className="text-sm text-fg-secondary">
              Nothing blocks this week.
              {sheet.warnings.length > 0
                ? ` ${sheet.warnings.length === 1 ? 'One warning needs' : `${sheet.warnings.length} warnings need`} a look first.`
                : ''}{' '}
              Approve it so payroll can send it.
            </p>
            {reopenedNote}
          </div>
        </div>
        {sheet.can.approve ? (
          <Button size="lg" leadingIcon={<Lock aria-hidden />} onClick={onApprove} data-testid="time-approve">
            Approve week
          </Button>
        ) : (
          <p className="text-sm text-fg-secondary">A supervisor or payroll approves it.</p>
        )}
      </section>
    );
  }
  return null;
}

function DayCell({ row, index }: { readonly row: SheetRow; readonly index: number }) {
  const cell = row.days[index];
  if (!cell) return <span className="text-fg-muted">·</span>;
  const blocking = cell.exceptions.some((entry) => entry.blocking);
  const warning = !blocking && cell.exceptions.some((entry) => !entry.accepted);
  const label = cell.exceptions.map((entry) => entry.label).join(', ');
  return (
    <Link
      href={routes.timePerson(row.personId, cell.date)}
      className={cn(
        'inline-flex min-w-14 items-center justify-end gap-1 rounded-md px-1.5 py-1 tabular-nums hover:bg-hover focus-visible:outline-2',
        blocking && 'bg-warning-subtle font-semibold text-warning-text',
        warning && 'text-fg',
      )}
      title={label || undefined}
      aria-label={`${row.name}, ${formatDate(cell.date)}: ${hours100Text(cell.hours100)} hours${label ? `. ${label}` : ''}`}
      data-testid={blocking ? 'sheet-cell-blocking' : 'sheet-cell'}
    >
      {blocking ? (
        <TriangleAlert aria-hidden className="size-3.5" />
      ) : warning ? (
        <AlertTriangle aria-hidden className="size-3.5 text-warning-text" />
      ) : cell.inProgress ? (
        <Moon aria-hidden className="size-3.5 text-success-text" />
      ) : null}
      {hours100Text(cell.hours100)}
    </Link>
  );
}

/** The timesheet table (wide screens) and a card list (phones). */
export function TimesheetView({
  sheet,
  only,
  agency,
}: {
  readonly sheet: TimesheetDto;
  readonly only: string | null;
  readonly agency: string | null;
}) {
  const [approveOpen, setApproveOpen] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const empty = useMemo(() => sheet.rows.length === 0, [sheet.rows.length]);
  if (!sheet.site) {
    return (
      <Teach
        icon={CalendarClock}
        title="No sites yet"
        why="Time cards belong to a site. Add your first site in Settings, then punches from the time clock land here."
        actions={<ButtonLink href={routes.settings()}>Open Settings</ButtonLink>}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="timesheet">
      <Toolbar sheet={sheet} only={only} agency={agency} />
      <StatusBanner
        sheet={sheet}
        onApprove={() => setApproveOpen(true)}
        onReopen={() => setReopenOpen(true)}
      />
      {empty ? (
        sheet.state === 'empty' ? (
          <Teach
            icon={CalendarClock}
            title={`No hours at ${sheet.site.name} this week`}
            why="Hours show up here as people clock in and out at the time clock or on their phones. Each row adds up a person's week, so you can fix it and approve it for payroll."
            points={[
              'Daily hours per person, with regular, overtime and double time',
              'Amber days need a fix, like a missing clock out',
              'Approve the week to lock it for payroll',
              'Payroll exports approved weeks as a file',
            ]}
            actions={
              <ButtonLink href={routes.settingsKiosks()} variant="secondary">
                Set up a time clock
              </ButtonLink>
            }
          />
        ) : (
          <p className="rounded-xl border border-border-subtle bg-panel px-4 py-6 text-center text-sm text-fg-secondary">
            Nobody matches this filter.{' '}
            <Link
              href={href(sheet, { only: null, agency: null }, { only, agency })}
              className="font-medium text-fg-link hover:underline"
            >
              Show everyone
            </Link>
          </p>
        )
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-xl border border-border-subtle bg-panel shadow-xs md:block">
            <table className="w-full min-w-[56rem] text-sm" data-testid="sheet-table">
              <caption className="sr-only">
                Hours at {sheet.site.name}, week of {formatDate(sheet.weekStart)}
              </caption>
              <thead className="border-b border-border-subtle bg-sunken text-xs text-fg-secondary">
                <tr>
                  <th scope="col" className="sticky left-0 bg-sunken px-4 py-2.5 text-left font-medium">
                    Person
                  </th>
                  {sheet.weekDates.map((date) => (
                    <th
                      key={date}
                      scope="col"
                      className={cn('px-2 py-2.5 text-right font-medium', date === sheet.today && 'text-fg')}
                    >
                      {DAY(date)} {DATE_NUM(date)}
                    </th>
                  ))}
                  <th scope="col" className="px-2 py-2.5 text-right font-medium">
                    Regular
                  </th>
                  <th scope="col" className="px-2 py-2.5 text-right font-medium">
                    Overtime
                  </th>
                  <th scope="col" className="px-2 py-2.5 text-right font-medium">
                    Double
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium text-fg">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {sheet.rows.map((row) => (
                  <tr key={row.personId} className="hover:bg-muted/60" data-testid="sheet-row">
                    <th scope="row" className="sticky left-0 bg-panel px-4 py-2 text-left font-normal">
                      <Link
                        href={routes.timePerson(row.personId, sheet.weekStart)}
                        className="block font-medium text-fg hover:underline"
                      >
                        {row.name}
                      </Link>
                      <span className="flex flex-wrap items-center gap-1.5 text-xs text-fg-secondary">
                        {row.number}
                        {row.kind === 'temp' ? <Badge tone="neutral">{row.agency ?? 'Temp'}</Badge> : null}
                        {row.blocking > 0 ? (
                          <Badge tone="warning">
                            {row.blocking === 1 ? '1 fix' : `${row.blocking} fixes`}
                          </Badge>
                        ) : null}
                      </span>
                    </th>
                    {sheet.weekDates.map((date, index) => (
                      <td key={date} className="px-1 py-2 text-right">
                        <DayCell row={row} index={index} />
                      </td>
                    ))}
                    <td className="px-2 py-2 text-right tabular-nums">{hours100Text(row.regular100)}</td>
                    <td
                      className={cn(
                        'px-2 py-2 text-right tabular-nums',
                        row.overtime100 > 0 ? 'font-medium text-fg' : 'text-fg-muted',
                      )}
                    >
                      {hours100Text(row.overtime100)}
                    </td>
                    <td
                      className={cn(
                        'px-2 py-2 text-right tabular-nums',
                        row.doubleTime100 > 0 ? 'font-medium text-fg' : 'text-fg-muted',
                      )}
                    >
                      {hours100Text(row.doubleTime100)}
                    </td>
                    <td className="px-4 py-2 text-right font-semibold tabular-nums text-fg">
                      {hours100Text(row.total100)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-border-strong bg-sunken font-semibold">
                <tr data-testid="sheet-totals">
                  <th scope="row" className="sticky left-0 bg-sunken px-4 py-2.5 text-left">
                    {sheet.totals.people} {sheet.totals.people === 1 ? 'person' : 'people'}
                  </th>
                  {sheet.totals.perDay.map((value, index) => (
                    <td key={sheet.weekDates[index]} className="px-2 py-2.5 text-right tabular-nums">
                      {value > 0 ? hours100Text(value) : ''}
                    </td>
                  ))}
                  <td className="px-2 py-2.5 text-right tabular-nums" data-testid="sheet-total-regular">
                    {hours100Text(sheet.totals.regular100)}
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums" data-testid="sheet-total-overtime">
                    {hours100Text(sheet.totals.overtime100)}
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums" data-testid="sheet-total-double">
                    {hours100Text(sheet.totals.doubleTime100)}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums" data-testid="sheet-total">
                    {hours100Text(sheet.totals.total100)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <ul className="flex flex-col gap-2 md:hidden" data-testid="sheet-cards">
            {sheet.rows.map((row) => (
              <li key={row.personId}>
                <Link
                  href={routes.timePerson(row.personId, sheet.weekStart)}
                  className={cn(
                    'block rounded-xl border bg-panel p-3 shadow-xs active:bg-pressed',
                    row.blocking > 0 ? 'border-warning/50' : 'border-border-subtle',
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-fg">{row.name}</p>
                      <p className="text-xs text-fg-secondary">
                        {row.number}
                        {row.kind === 'temp' ? `, ${row.agency ?? 'Temp'}` : ''}
                      </p>
                    </div>
                    <p className="text-right">
                      <span className="block text-xl font-semibold text-fg tabular-nums">
                        {hours100Text(row.total100)}
                      </span>
                      <span className="text-xs text-fg-secondary">hours</span>
                    </p>
                  </div>
                  <div className="mt-2 grid grid-cols-7 gap-1 text-center text-[11px] tabular-nums">
                    {sheet.weekDates.map((date, index) => {
                      const cell = row.days[index];
                      const blocking = cell?.exceptions.some((entry) => entry.blocking);
                      return (
                        <span
                          key={date}
                          className={cn(
                            'rounded-md py-1',
                            blocking
                              ? 'bg-warning-subtle font-semibold text-warning-text'
                              : 'bg-sunken text-fg-secondary',
                          )}
                        >
                          <span className="block text-fg-muted">{DAY(date, 'narrow')}</span>
                          {cell ? hours100Text(cell.hours100) : '·'}
                        </span>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-xs text-fg-secondary tabular-nums">
                    Regular {hours100Text(row.regular100)} · Overtime {hours100Text(row.overtime100)}
                    {row.doubleTime100 > 0 ? ` · Double ${hours100Text(row.doubleTime100)}` : ''}
                  </p>
                </Link>
              </li>
            ))}
            <li
              className="rounded-xl bg-sunken px-3 py-2 text-sm font-semibold text-fg tabular-nums"
              data-testid="sheet-cards-total"
            >
              {sheet.totals.people} {sheet.totals.people === 1 ? 'person' : 'people'}:{' '}
              {hours100Text(sheet.totals.total100)} hours, {hours100Text(sheet.totals.overtime100)} overtime
            </li>
          </ul>
        </>
      )}
      {sheet.readOnly ? (
        <p className="text-xs text-fg-secondary">
          You see your crew only. Your supervisor fixes time cards and approves the week.
        </p>
      ) : null}
      {approveOpen ? <ApproveDialog sheet={sheet} open onClose={() => setApproveOpen(false)} /> : null}
      {reopenOpen ? <ReopenDialog sheet={sheet} open onClose={() => setReopenOpen(false)} /> : null}
    </div>
  );
}
