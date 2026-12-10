'use client';
/** My time off in My work (docs/crew/SPEC.md 6.1 `/me`): my balances, ask for time off, my requests and cancel. */
import { useState } from 'react';
import { CalendarOff, CalendarPlus } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import { Button } from '@/components/ui';
import type { PersonTimeOffDto, TimeOffRequestDto } from '@/server/domain/time-off-reads';
import { AskDialog } from '@/features/time-off/ask-dialog';
import { CancelDialog, hoursWords, StatusBadge, TypeDot, whenText } from '@/features/time-off/request-bits';
import { balanceText } from '@/lib/time-off';

export function MyTimeOff({ data }: { readonly data: PersonTimeOffDto }) {
  const [asking, setAsking] = useState(false);
  const [cancelling, setCancelling] = useState<TimeOffRequestDto | null>(null);
  const open = data.requests.filter(
    (request) =>
      request.status === 'pending' || (request.status === 'approved' && request.endDate >= data.today),
  );
  const past = data.requests.filter((request) => !open.includes(request)).slice(0, 6);
  return (
    <Panel
      title="My time off"
      className="lg:col-span-2"
      action={
        <Button
          size="sm"
          leadingIcon={<CalendarPlus aria-hidden />}
          onClick={() => setAsking(true)}
          data-testid="me-ask-time-off"
        >
          Ask for time off
        </Button>
      }
    >
      <div className="flex flex-col gap-4" data-testid="my-time-off">
        {data.balances.length > 0 ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {data.balances.map((balance) => (
              <div
                key={balance.typeId}
                className="rounded-lg border border-border-subtle bg-sunken px-3 py-2"
                data-testid="my-balance"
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
                <p className="text-xs text-fg-secondary">{balance.typeName} left</p>
              </div>
            ))}
          </div>
        ) : null}
        {open.length === 0 && past.length === 0 ? (
          <Teach
            size="sm"
            icon={CalendarOff}
            title="No time off asked for yet"
            why="Pick the days and Crew shows the hours it uses and your balance after. Your supervisor decides and you get a notice here."
            testId="me-no-time-off"
          />
        ) : (
          <ul className="divide-y divide-border-subtle">
            {[...open, ...past].map((request) => {
              const canCancel =
                request.status === 'pending' ||
                (request.status === 'approved' && request.startDate > data.today);
              return (
                <li
                  key={request.id}
                  className="flex flex-wrap items-center gap-2 py-2 text-sm"
                  data-testid="my-time-off-request"
                >
                  <StatusBadge status={request.status} />
                  <span className="inline-flex items-center gap-1.5 font-medium text-fg">
                    <TypeDot color={request.color} />
                    {request.typeName}
                  </span>
                  <span className="text-fg">{whenText(request)}</span>
                  <span className="text-xs text-fg-secondary">{hoursWords(request)}</span>
                  {request.declineReason ? (
                    <span className="text-xs text-fg-secondary">Note: {request.declineReason}</span>
                  ) : null}
                  {canCancel ? (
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
              );
            })}
          </ul>
        )}
      </div>
      {asking ? <AskDialog types={data.types} today={data.today} onClose={() => setAsking(false)} /> : null}
      {cancelling ? <CancelDialog request={cancelling} own onClose={() => setCancelling(null)} /> : null}
    </Panel>
  );
}
