'use client';
/**
 * `/time-off` (docs/crew/SPEC.md 6.1): requests waiting (approve or decline, with the balance after and
 * the shifts it would clear), a calendar of who is out by site, the balances table (payroll can set,
 * adjust or import), and what was decided lately. "Enter time off" lets a supervisor add it for someone.
 */
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import {
  CalendarCheck,
  CalendarDays,
  CalendarPlus,
  CalendarX,
  ChevronLeft,
  ChevronRight,
  Inbox,
  Pencil,
  Scale,
  Users,
} from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import { ButtonLink } from '@/components/crew/button-link';
import {
  Badge,
  Button,
  IconButton,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/components/ui';
import { cn } from '@/components/ui/cn';
import type { PendingDto, TimeOffPageDto, TimeOffRequestDto } from '@/server/domain/time-off-reads';
import { addDays, formatDate, formatWhen } from '@/lib/dates';
import { shortDay } from '@/lib/notices';
import { routes } from '@/lib/routes';
import { balanceText } from '@/lib/time-off';
import { hoursText } from '@/lib/time/round';
import { AskDialog } from './ask-dialog';
import { BalanceDialog, type BalanceTarget } from './balance-dialog';
import { BalanceImport } from './balance-import';
import { CancelDialog, DecideDialog, hoursWords, StatusBadge, TypeDot, whenText } from './request-bits';

const WEEKDAY = (date: string) =>
  new Intl.DateTimeFormat('en-US', { weekday: 'narrow', timeZone: 'UTC' }).format(
    new Date(`${date}T12:00:00Z`),
  );

function PendingCard({
  request,
  onDecide,
}: {
  readonly request: PendingDto;
  readonly onDecide: (request: PendingDto, approve: boolean) => void;
}) {
  return (
    <li className="flex flex-col gap-3 px-4 py-3 lg:flex-row lg:items-start" data-testid="pending-request">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            href={`${routes.person(request.personId)}?tab=time-off`}
            className="font-medium text-fg hover:underline"
          >
            {request.name}
          </Link>
          <span className="text-xs text-fg-secondary">
            {request.number} · {request.siteName}
          </span>
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-fg">
          <TypeDot color={request.color} />
          <span className="font-medium">{request.typeName}</span>
          <span>{whenText(request)}</span>
          <span className="text-fg-secondary">{hoursWords(request)}</span>
        </p>
        {request.reason ? (
          <p className="mt-1 text-sm text-fg-secondary">They said: {request.reason}</p>
        ) : null}
        <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
          {request.usesBalance && request.balanceBefore !== null && request.balanceAfter !== null ? (
            <Badge tone={request.balanceAfter < 0 ? 'warning' : 'neutral'}>
              Balance {balanceText(request.balanceBefore)} to {balanceText(request.balanceAfter)}
            </Badge>
          ) : null}
          {request.shifts.length > 0 ? (
            <Badge tone="info">
              {request.shifts.length === 1 ? 'On 1 shift' : `On ${request.shifts.length} shifts`}:{' '}
              {request.shifts
                .slice(0, 3)
                .map((shift) => shortDay(shift.workDate))
                .join(', ')}
            </Badge>
          ) : (
            <Badge>No shifts those days</Badge>
          )}
          {request.overlapsWith > 0 ? (
            <Badge tone="warning">
              {request.overlapsWith === 1
                ? '1 other person is out then'
                : `${request.overlapsWith} others are out then`}
            </Badge>
          ) : null}
          {request.lockedWeeks.length > 0 ? (
            <Badge tone="danger">Week of {formatDate(request.lockedWeeks[0]!)} is approved</Badge>
          ) : null}
          <span className="self-center text-fg-muted">Asked {formatWhen(request.askedAt)}</span>
        </div>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button
          size="sm"
          leadingIcon={<CalendarCheck aria-hidden />}
          onClick={() => onDecide(request, true)}
          data-testid="approve-request"
        >
          Approve
        </Button>
        <Button
          size="sm"
          variant="secondary"
          leadingIcon={<CalendarX aria-hidden />}
          onClick={() => onDecide(request, false)}
          data-testid="decline-request"
        >
          Decline
        </Button>
      </div>
    </li>
  );
}

function Calendar({ data }: { readonly data: TimeOffPageDto }) {
  const router = useRouter();
  const params = useSearchParams();
  const go = (from: string) => {
    const next = new URLSearchParams(params.toString());
    next.set('from', from);
    next.set('tab', 'out');
    router.push(`/time-off?${next.toString()}`);
  };
  const { dates, rows, outByDate } = data.calendar;
  return (
    <Panel
      title={`Who is out, ${shortDay(dates[0]!)} to ${shortDay(dates.at(-1)!)}`}
      action={
        <span className="flex items-center gap-1">
          <IconButton
            label="Two weeks back"
            icon={<ChevronLeft aria-hidden />}
            onClick={() => go(addDays(dates[0]!, -14))}
          />
          <Button size="sm" variant="ghost" onClick={() => go(data.today)}>
            Today
          </Button>
          <IconButton
            label="Two weeks ahead"
            icon={<ChevronRight aria-hidden />}
            onClick={() => go(addDays(dates[0]!, 14))}
          />
        </span>
      }
      bodyClassName="p-0"
    >
      {rows.length === 0 ? (
        <Teach
          size="sm"
          icon={CalendarDays}
          title="Nobody is out these two weeks"
          why="Approved time off shows here as a filled box, and requests still waiting as an outline, so you can see a busy week before you say yes."
        />
      ) : (
        <div className="overflow-x-auto" data-testid="out-calendar">
          <table className="w-full min-w-[720px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border-subtle">
                <th
                  scope="col"
                  className="sticky left-0 bg-panel px-3 py-2 text-left text-xs font-medium text-fg-secondary"
                >
                  Person
                </th>
                {dates.map((date, index) => (
                  <th
                    key={date}
                    scope="col"
                    className={cn(
                      'px-1 py-2 text-center text-xs font-medium',
                      date === data.today ? 'text-primary-text' : 'text-fg-secondary',
                    )}
                  >
                    <span className="block">{WEEKDAY(date)}</span>
                    <span className="block tabular-nums">{Number(date.slice(8))}</span>
                    <span className="block text-[10px] text-fg-muted tabular-nums">
                      {outByDate[index] ? `${outByDate[index]} out` : ''}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.personId} className="border-b border-border-subtle">
                  <th scope="row" className="sticky left-0 bg-panel px-3 py-1.5 text-left font-normal">
                    <Link
                      href={`${routes.person(row.personId)}?tab=time-off`}
                      className="text-fg hover:underline"
                    >
                      {row.name}
                    </Link>
                  </th>
                  {row.cells.map((cell, index) => (
                    <td key={dates[index]} className="px-0.5 py-1 text-center">
                      {cell ? (
                        <span
                          className={cn(
                            'mx-auto block h-6 w-full max-w-9 rounded',
                            cell.status === 'pending' ? 'border-2 border-dashed bg-transparent' : '',
                            cell.minutes === 0 ? 'opacity-40' : '',
                          )}
                          style={
                            cell.status === 'pending'
                              ? { borderColor: cell.color ?? 'var(--color-border-strong)' }
                              : { background: cell.color ?? 'var(--color-border-strong)' }
                          }
                          title={`${cell.typeName}${cell.status === 'pending' ? ', waiting' : ''}${cell.minutes > 0 ? `, ${hoursText(cell.minutes)} h` : ', a day off anyway'}`}
                        />
                      ) : null}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="flex flex-wrap items-center gap-3 px-3 py-2 text-xs text-fg-secondary">
            {data.types.map((type) => (
              <span key={type.id} className="inline-flex items-center gap-1">
                <TypeDot color={type.color} />
                {type.name}
              </span>
            ))}
            <span>Outlined: still waiting for a decision.</span>
          </p>
        </div>
      )}
    </Panel>
  );
}

function Balances({
  data,
  onEdit,
}: {
  readonly data: TimeOffPageDto;
  readonly onEdit: (target: BalanceTarget) => void;
}) {
  const types = data.balances.types;
  return (
    <div className="flex flex-col gap-4">
      {data.can.balance ? (
        <Panel title="Import balances">
          <BalanceImport imports={data.imports} />
        </Panel>
      ) : null}
      <Panel title="Balances" bodyClassName="p-0">
        {types.length === 0 ? (
          <Teach
            size="sm"
            icon={Scale}
            title="No kind of time off uses a balance"
            why="Turn on Uses a balance for a kind of time off in Settings, and its balances show here."
          />
        ) : (
          <Table data-testid="balances-table">
            <TableHead>
              <TableRow>
                <TableHeaderCell>Person</TableHeaderCell>
                {types.map((type) => (
                  <TableHeaderCell key={type.id} numeric>
                    {type.name}
                  </TableHeaderCell>
                ))}
                {data.can.balance ? (
                  <TableHeaderCell className="w-16">
                    <span className="sr-only">Change</span>
                  </TableHeaderCell>
                ) : null}
              </TableRow>
            </TableHead>
            <TableBody>
              {data.balances.rows.map((row) => (
                <TableRow key={row.personId} data-testid="balance-row">
                  <TableCell>
                    <Link
                      href={`${routes.person(row.personId)}?tab=time-off`}
                      className="text-fg hover:underline"
                    >
                      {row.name}
                    </Link>
                    <span className="ml-2 text-xs text-fg-muted">{row.number}</span>
                  </TableCell>
                  {types.map((type) => (
                    <TableCell
                      key={type.id}
                      numeric
                      className={(row.minutes[type.id] ?? 0) < 0 ? 'font-medium text-warning-text' : ''}
                    >
                      {balanceText(row.minutes[type.id] ?? 0)}
                    </TableCell>
                  ))}
                  {data.can.balance ? (
                    <TableCell>
                      <IconButton
                        size="sm"
                        label={`Change ${row.name}'s balance`}
                        icon={<Pencil aria-hidden />}
                        onClick={() =>
                          onEdit({
                            personId: row.personId,
                            name: row.name,
                            typeId: types[0]!.id,
                            minutes: row.minutes,
                          })
                        }
                      />
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {!data.can.balance ? (
          <p className="border-t border-border-subtle px-4 py-2 text-xs text-fg-secondary">
            Payroll sets, adjusts and imports balances. Approving time off takes the hours out on its own.
          </p>
        ) : null}
      </Panel>
    </div>
  );
}

function Recent({
  rows,
  onCancel,
}: {
  readonly rows: readonly TimeOffRequestDto[];
  readonly onCancel: (row: TimeOffRequestDto) => void;
}) {
  if (rows.length === 0)
    return (
      <Panel>
        <Teach
          size="sm"
          icon={Inbox}
          title="Nothing decided in the last 30 days"
          why="Approved, declined and cancelled time off shows here with who decided it."
        />
      </Panel>
    );
  return (
    <Panel title="Decided in the last 30 days" bodyClassName="p-0">
      <ul className="divide-y divide-border-subtle">
        {rows.map((row) => (
          <li
            key={row.id}
            className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm"
            data-testid="recent-request"
          >
            <StatusBadge status={row.status} />
            <Link
              href={`${routes.person(row.personId)}?tab=time-off`}
              className="font-medium text-fg hover:underline"
            >
              {row.name}
            </Link>
            <span className="inline-flex items-center gap-1.5 text-fg">
              <TypeDot color={row.color} />
              {row.typeName}, {whenText(row)}
            </span>
            <span className="text-xs text-fg-secondary">
              {hoursWords(row)}
              {row.decidedBy ? `. ${row.decidedBy}, ${formatWhen(row.decidedAt)}` : ''}
              {row.declineReason ? `. ${row.declineReason}` : ''}
            </span>
            {row.status === 'approved' ? (
              <Button size="xs" variant="ghost" className="ml-auto" onClick={() => onCancel(row)}>
                Cancel it
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function TimeOffView({ data, tab }: { readonly data: TimeOffPageDto; readonly tab: string | null }) {
  const router = useRouter();
  const params = useSearchParams();
  const [asking, setAsking] = useState(false);
  const [deciding, setDeciding] = useState<{ request: PendingDto; approve: boolean } | null>(null);
  const [cancelling, setCancelling] = useState<TimeOffRequestDto | null>(null);
  const [editing, setEditing] = useState<BalanceTarget | null>(null);
  const current = tab === 'out' || tab === 'balances' || tab === 'decided' ? tab : 'waiting';
  const setTab = (value: string) => {
    const next = new URLSearchParams(params.toString());
    next.set('tab', value);
    router.replace(`/time-off?${next.toString()}`, { scroll: false });
  };
  return (
    <div className="flex flex-col gap-4" data-testid="time-off">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {data.sites.length > 1 ? (
          <div className="w-full sm:w-56">
            <Select
              aria-label="Site"
              value={data.siteId ?? 'all'}
              onValueChange={(value) => {
                const next = new URLSearchParams(params.toString());
                if (value === 'all') next.delete('site');
                else next.set('site', value);
                router.push(`/time-off?${next.toString()}`);
              }}
              options={[
                { value: 'all', label: 'Every site' },
                ...data.sites.map((site) => ({ value: site.id, label: site.name })),
              ]}
            />
          </div>
        ) : (
          <span />
        )}
        <Button
          leadingIcon={<CalendarPlus aria-hidden />}
          onClick={() => setAsking(true)}
          disabled={data.people.length === 0}
          data-testid="enter-time-off"
        >
          Enter time off
        </Button>
      </div>
      <Tabs value={current} onValueChange={setTab}>
        <div className="-mx-1 overflow-x-auto px-1">
          <TabsList
            variant="underline"
            aria-label="Time off views"
            className="w-max min-w-full whitespace-nowrap"
          >
            <TabsTrigger
              value="waiting"
              count={data.pending.length}
              icon={<Inbox aria-hidden className="size-4" />}
            >
              Waiting
            </TabsTrigger>
            <TabsTrigger value="out" icon={<CalendarDays aria-hidden className="size-4" />}>
              Who is out
            </TabsTrigger>
            <TabsTrigger value="balances" icon={<Scale aria-hidden className="size-4" />}>
              Balances
            </TabsTrigger>
            <TabsTrigger value="decided" icon={<Users aria-hidden className="size-4" />}>
              Decided
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="waiting" className="pt-4">
          {data.pending.length === 0 ? (
            <Panel>
              <Teach
                icon={CalendarCheck}
                title="No time off is waiting"
                why="When someone asks for time off in My work, it lands here with the hours it uses, their balance after, and the shifts it would leave open. You decide in one tap and they get a notice."
                points={[
                  'Hours worked out from their schedule',
                  'Balance before and after',
                  'Who else is out those days',
                  'Take them off the shifts in the same step',
                ]}
                actions={
                  <Button onClick={() => setAsking(true)} leadingIcon={<CalendarPlus aria-hidden />}>
                    Enter time off for someone
                  </Button>
                }
              />
            </Panel>
          ) : (
            <section className="rounded-xl border border-warning/45 bg-panel shadow-xs">
              <header className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
                <h2 className="text-base font-semibold text-fg">Waiting for you</h2>
                <Badge tone="warning">{data.pending.length}</Badge>
              </header>
              <ul className="divide-y divide-border-subtle">
                {data.pending.map((request) => (
                  <PendingCard
                    key={request.id}
                    request={request}
                    onDecide={(item, approve) => setDeciding({ request: item, approve })}
                  />
                ))}
              </ul>
            </section>
          )}
        </TabsContent>
        <TabsContent value="out" className="pt-4">
          <Calendar data={data} />
        </TabsContent>
        <TabsContent value="balances" className="pt-4">
          <Balances data={data} onEdit={setEditing} />
        </TabsContent>
        <TabsContent value="decided" className="pt-4">
          <Recent rows={data.recent} onCancel={setCancelling} />
        </TabsContent>
      </Tabs>
      {data.can.types ? (
        <p className="text-xs text-fg-secondary">
          Kinds of time off (paid or not, uses a balance) are set in{' '}
          <ButtonLink href={`${routes.settings()}#time-off-types`} variant="ghost" size="xs">
            Settings
          </ButtonLink>
        </p>
      ) : null}
      {asking ? (
        <AskDialog
          types={data.types}
          today={data.today}
          people={data.people}
          forSomeone
          onClose={() => setAsking(false)}
        />
      ) : null}
      {deciding ? (
        <DecideDialog
          request={deciding.request}
          approve={deciding.approve}
          onClose={() => setDeciding(null)}
        />
      ) : null}
      {cancelling ? (
        <CancelDialog request={cancelling} own={false} onClose={() => setCancelling(null)} />
      ) : null}
      {editing ? (
        <BalanceDialog target={editing} types={data.balances.types} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}
