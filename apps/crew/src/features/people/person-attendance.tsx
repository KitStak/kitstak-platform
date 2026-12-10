'use client';
/** The Attendance tab of a person (docs/crew/SPEC.md 6.1 `/people/[id]`): the last 90 days, with excuse, void and called out. */
import { useState } from 'react';
import Link from 'next/link';
import { ListChecks, PhoneOff } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import { Button } from '@/components/ui';
import type { AttendanceEventDto, PersonCount } from '@/server/domain/attendance';
import { CalledOutDialog, EventDialog, EventRow } from '@/features/attendance/event-bits';
import { formatDate } from '@/lib/dates';

export function PersonAttendance({
  personId,
  personName,
  data,
}: {
  readonly personId: string;
  readonly personName: string;
  readonly data: {
    readonly events: readonly AttendanceEventDto[];
    readonly counts: PersonCount | null;
    readonly from: string;
    readonly to: string;
    readonly canEdit: boolean;
  };
}) {
  const [acting, setActing] = useState<{
    event: AttendanceEventDto;
    act: 'excuse' | 'unexcuse' | 'void';
  } | null>(null);
  const [calling, setCalling] = useState(false);
  const c = data.counts;
  return (
    <div className="flex flex-col gap-4" data-testid="person-attendance">
      <Panel
        title={`Last 90 days, ${formatDate(data.from)} to ${formatDate(data.to)}`}
        action={
          data.canEdit ? (
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<PhoneOff aria-hidden />}
              onClick={() => setCalling(true)}
            >
              Mark called out
            </Button>
          ) : null
        }
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['Late', c?.late ?? 0],
            ['Left early', c?.earlyOut ?? 0],
            ['No call, no show', c?.noShow ?? 0],
            ['Called out', c?.calledOut ?? 0],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg border border-border-subtle bg-sunken px-3 py-2">
              <p className="text-xl font-semibold text-fg tabular-nums">{value}</p>
              <p className="text-xs text-fg-secondary">{label}</p>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-fg-secondary">
          Excused and voided events do not count.{' '}
          <Link
            href={`/attendance?person=${personId}&from=${data.from}&to=${data.to}&state=all`}
            className="text-fg-link hover:underline"
          >
            Open in Attendance
          </Link>
        </p>
      </Panel>
      <section className="rounded-xl border border-border-subtle bg-panel shadow-xs">
        {data.events.length === 0 ? (
          <Teach
            size="sm"
            icon={ListChecks}
            title={`${personName} has a clean record`}
            why="Lates, early outs and no call, no shows are found from the time clock each night and show here. Approved time off never counts."
          />
        ) : (
          <ul className="divide-y divide-border-subtle">
            {data.events.map((event) => (
              <EventRow
                key={event.id}
                event={event}
                canEdit={data.canEdit}
                showPerson={false}
                onAct={(item, act) => setActing({ event: item, act })}
              />
            ))}
          </ul>
        )}
      </section>
      {acting ? <EventDialog event={acting.event} act={acting.act} onClose={() => setActing(null)} /> : null}
      {calling ? (
        <CalledOutDialog
          today={data.to}
          personId={personId}
          personName={personName}
          onClose={() => setCalling(false)}
        />
      ) : null}
    </div>
  );
}
