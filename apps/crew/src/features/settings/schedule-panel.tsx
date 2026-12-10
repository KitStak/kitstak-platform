'use client';
/** Settings: schedule notices (email on or off) and sample data (load, clear). docs/crew/SPEC.md 6.1 and 10. */
import { useState } from 'react';
import { Database, Trash2 } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Button, ConfirmDialog, Switch } from '@/components/ui';
import {
  clearSampleDataAction,
  loadSampleDataAction,
  setScheduleEmailAction,
} from '@/server/actions/settings';
import { formatWhen } from '@/lib/dates';
import { useRun } from '@/features/people/bits';

export function NoticesPanel({ scheduleEmail }: { readonly scheduleEmail: boolean }) {
  const { run, pending } = useRun();
  return (
    <Panel title="Schedule notices">
      <div className="flex items-start gap-3">
        <Switch
          checked={scheduleEmail}
          disabled={pending !== null}
          onCheckedChange={(on) =>
            void run('email', () => setScheduleEmailAction({ on }), {
              success: on ? 'Schedule email is on' : 'Schedule email is off',
            })
          }
          aria-label="Email the schedule"
          data-testid="schedule-email"
        />
        <div className="text-sm">
          <p className="font-medium text-fg">Email the schedule</p>
          <p className="text-fg-secondary">
            When you publish a week, each person whose shifts changed gets one email, if they have an email
            address. Notices in Crew always go. No text messages.
          </p>
        </div>
      </div>
    </Panel>
  );
}

export function SamplePanel({
  loaded,
  loadedAt,
  people,
}: {
  readonly loaded: boolean;
  readonly loadedAt: string | null;
  readonly people: number;
}) {
  const { run, pending } = useRun();
  const [clearing, setClearing] = useState(false);
  return (
    <Panel title="Sample data">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 text-sm text-fg-secondary">
          {loaded
            ? `Sample data is loaded${loadedAt ? ` since ${formatWhen(loadedAt)}` : ''}: one sample site with ${people} people and two weeks of shifts. Clearing it removes only the sample rows.`
            : 'Try Crew with one sample site, 10 people and two weeks of shifts: this week published, next week a draft with open slots. It never counts toward your bill and clears in one click.'}
        </p>
        {loaded ? (
          <Button
            variant="secondary"
            leadingIcon={<Trash2 aria-hidden />}
            onClick={() => setClearing(true)}
            data-testid="sample-clear"
          >
            Clear sample data
          </Button>
        ) : (
          <Button
            leadingIcon={<Database aria-hidden />}
            loading={pending === 'load'}
            onClick={() =>
              void run('load', () => loadSampleDataAction({}), {
                success: 'Sample data loaded',
                failure: 'Sample data did not load',
              })
            }
            data-testid="sample-load"
          >
            Load sample data
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={clearing}
        onOpenChange={setClearing}
        destructive
        title="Clear sample data?"
        description="The sample site, its 10 people and their shifts are removed. Your own people and shifts stay as they are."
        confirmLabel="Clear sample data"
        loading={pending === 'clear'}
        onConfirm={async () => {
          if (await run('clear', () => clearSampleDataAction({}), { success: 'Sample data cleared' }))
            setClearing(false);
        }}
      />
    </Panel>
  );
}
