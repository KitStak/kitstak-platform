'use client';
/** The Time off tab of a person (docs/crew/SPEC.md 6.1 `/people/[id]`): balances, requests and the balance ledger. */
import { useState } from 'react';
import { CalendarOff, CalendarPlus, Pencil } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import { Button, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '@/components/ui';
import type { PersonTimeOffDto, TimeOffRequestDto } from '@/server/domain/time-off-reads';
import { AskDialog } from '@/features/time-off/ask-dialog';
import { BalanceDialog, type BalanceTarget } from '@/features/time-off/balance-dialog';
import { CancelDialog, hoursWords, StatusBadge, TypeDot, whenText } from '@/features/time-off/request-bits';
import { formatDate, formatWhen } from '@/lib/dates';
import { balanceText } from '@/lib/time-off';

export function PersonTimeOff({ data }: { readonly data: PersonTimeOffDto }) {
  const [asking, setAsking] = useState(false);
  const [cancelling, setCancelling] = useState<TimeOffRequestDto | null>(null);
  const [editing, setEditing] = useState<BalanceTarget | null>(null);
  const balanceTypes = data.types.filter((type) => type.usesBalance);
  const minutes = Object.fromEntries(data.balances.map((balance) => [balance.typeId, balance.minutes]));
  return (
    <div className="flex flex-col gap-4" data-testid="person-time-off">
      <Panel
        title="Balances"
        action={
          <span className="flex gap-2">
            {data.can.balance && balanceTypes.length > 0 ? (
              <Button
                size="sm"
                variant="secondary"
                leadingIcon={<Pencil aria-hidden />}
                onClick={() =>
                  setEditing({
                    personId: data.personId,
                    name: data.name,
                    typeId: balanceTypes[0]!.id,
                    minutes,
                  })
                }
              >
                Change a balance
              </Button>
            ) : null}
            {data.can.ask ? (
              <Button size="sm" leadingIcon={<CalendarPlus aria-hidden />} onClick={() => setAsking(true)}>
                Enter time off
              </Button>
            ) : null}
          </span>
        }
      >
        {data.balances.length === 0 ? (
          <p className="text-sm text-fg-muted">No kind of time off uses a balance.</p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {data.balances.map((balance) => (
              <div
                key={balance.typeId}
                className="rounded-lg border border-border-subtle bg-sunken px-3 py-2"
              >
                <p
                  className={
                    balance.minutes < 0
                      ? 'text-xl font-semibold text-warning-text tabular-nums'
                      : 'text-xl font-semibold text-fg tabular-nums'
                  }
                >
                  {balanceText(balance.minutes)}
                </p>
                <p className="text-xs text-fg-secondary">{balance.typeName}</p>
              </div>
            ))}
          </div>
        )}
      </Panel>
      <Panel title="Requests" bodyClassName="p-0">
        {data.requests.length === 0 ? (
          <Teach
            size="sm"
            icon={CalendarOff}
            title="No time off yet"
            why="Time off they ask for in My work, or that you enter here, shows with its hours and who decided it."
          />
        ) : (
          <ul className="divide-y divide-border-subtle">
            {data.requests.map((request) => (
              <li
                key={request.id}
                className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm"
                data-testid="person-time-off-request"
              >
                <StatusBadge status={request.status} />
                <span className="inline-flex items-center gap-1.5 font-medium text-fg">
                  <TypeDot color={request.color} />
                  {request.typeName}
                </span>
                <span>{whenText(request)}</span>
                <span className="text-xs text-fg-secondary">
                  {hoursWords(request)}
                  {request.decidedBy ? `. ${request.decidedBy}, ${formatWhen(request.decidedAt)}` : ''}
                  {request.reason ? `. They said: ${request.reason}` : ''}
                  {request.declineReason ? `. Note: ${request.declineReason}` : ''}
                </span>
                {data.can.decide && (request.status === 'pending' || request.status === 'approved') ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    className="ml-auto"
                    onClick={() => setCancelling(request)}
                  >
                    Cancel
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Balance ledger" bodyClassName="p-0">
        {data.ledger.length === 0 ? (
          <p className="px-4 py-3 text-sm text-fg-muted">
            Nothing yet. Every balance change shows here with who made it.
          </p>
        ) : (
          <Table data-testid="person-ledger">
            <TableHead>
              <TableRow>
                <TableHeaderCell>Day</TableHeaderCell>
                <TableHeaderCell>Kind</TableHeaderCell>
                <TableHeaderCell>What</TableHeaderCell>
                <TableHeaderCell numeric>Hours</TableHeaderCell>
                <TableHeaderCell>By</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {data.ledger.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell className="whitespace-nowrap">{formatDate(entry.entryDate)}</TableCell>
                  <TableCell>{entry.typeName}</TableCell>
                  <TableCell>
                    {entry.reasonLabel}
                    {entry.note ? (
                      <span className="block text-xs text-fg-secondary">{entry.note}</span>
                    ) : null}
                  </TableCell>
                  <TableCell numeric className={entry.minutes < 0 ? 'text-fg-secondary' : 'text-fg'}>
                    {entry.minutes > 0 ? `+${balanceText(entry.minutes)}` : balanceText(entry.minutes)}
                  </TableCell>
                  <TableCell className="text-xs text-fg-secondary">{entry.by ?? ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
      {asking ? (
        <AskDialog
          types={data.types}
          today={data.today}
          personId={data.personId}
          personName={data.name}
          forSomeone
          onClose={() => setAsking(false)}
        />
      ) : null}
      {cancelling ? (
        <CancelDialog request={cancelling} own={false} onClose={() => setCancelling(null)} />
      ) : null}
      {editing ? (
        <BalanceDialog target={editing} types={balanceTypes} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}
