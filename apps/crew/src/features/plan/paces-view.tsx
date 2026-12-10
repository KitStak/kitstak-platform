'use client';
/** `/plan/paces`: paces grouped by kind of work, the one in force today marked, with add, change and remove. */
import { useState } from 'react';
import { Gauge, Pencil, Plus, Trash2 } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import {
  Badge,
  Button,
  ConfirmDialog,
  IconButton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@/components/ui';
import { removePaceAction } from '@/server/actions/plan';
import type { PaceDto, PacesPageDto } from '@/server/domain/plan';
import { formatDate } from '@/lib/dates';
import { ACTIVITY_LABELS, PLAN_ACTIVITIES, type PlanActivity } from '@/lib/plan';
import { useRun } from '@/features/people/bits';
import { PaceDialog, type PaceEdit } from './plan-dialogs';

type Ask = { readonly editing: PaceEdit | null; readonly activity: PlanActivity | null };

export function PacesView({ data, allSites }: { readonly data: PacesPageDto; readonly allSites: boolean }) {
  const { run, pending } = useRun();
  const [dialog, setDialog] = useState<Ask | null>(null);
  const [removing, setRemoving] = useState<PaceDto | null>(null);
  const add = (activity: PlanActivity | null = null) => setDialog({ editing: null, activity });
  const dialogEl = dialog ? (
    <PaceDialog
      key={dialog.editing?.id ?? `new-${dialog.activity ?? ''}`}
      open
      onOpenChange={(open) => (open ? null : setDialog(null))}
      sites={data.sites}
      today={data.today}
      editing={dialog.editing}
      allSites={allSites}
      startActivity={dialog.activity}
    />
  ) : null;
  if (data.paces.length === 0) {
    return (
      <Panel>
        <Teach
          testId="paces-empty"
          icon={Gauge}
          title="Add your first target pace"
          why="A pace is how much one person does in an hour, like 16 kits or 60 cartons. With a pace, the plan turns 1,200 kits into 75 hours of work, and the hours into people."
          points={[
            'One pace per kind of work: kit builds, receiving, pick and pack',
            'A pace for one site, or for every site',
            'A start date, so last month keeps its old numbers',
            'Work with no pace is listed on the plan and left out of the hours',
          ]}
          actions={
            data.canManage ? (
              <Button leadingIcon={<Plus aria-hidden />} onClick={() => add()} data-testid="pace-add">
                Add a pace
              </Button>
            ) : null
          }
        />
        {dialogEl}
      </Panel>
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="paces-view">
      {data.canManage ? (
        <div className="flex justify-end">
          <Button leadingIcon={<Plus aria-hidden />} onClick={() => add()} data-testid="pace-add">
            Add a pace
          </Button>
        </div>
      ) : null}
      {PLAN_ACTIVITIES.map((activity) => {
        const rows = data.paces.filter((pace) => pace.activity === activity);
        return (
          <Panel
            key={activity}
            title={ACTIVITY_LABELS[activity]}
            action={
              data.canManage ? (
                <Button
                  size="sm"
                  variant="ghost"
                  leadingIcon={<Plus aria-hidden />}
                  onClick={() => add(activity)}
                >
                  Add
                </Button>
              ) : null
            }
          >
            {rows.length === 0 ? (
              <p className="text-sm text-fg-muted">
                No pace yet. Work of this kind is listed on the plan as &quot;Add a target pace&quot; and left
                out of the hours.
              </p>
            ) : (
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Site</TableHeaderCell>
                    <TableHeaderCell numeric>Per labor hour</TableHeaderCell>
                    <TableHeaderCell>Starts on</TableHeaderCell>
                    <TableHeaderCell className="hidden md:table-cell">Note</TableHeaderCell>
                    {data.canManage ? <TableHeaderCell className="w-20">{''}</TableHeaderCell> : null}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {rows.map((pace) => (
                    <TableRow key={pace.id} data-testid="pace-row">
                      <TableCell>
                        <span className="flex flex-wrap items-center gap-2">
                          {pace.siteName}
                          {pace.current ? (
                            <Badge tone="success">In use today</Badge>
                          ) : pace.effectiveFrom > data.today ? (
                            <Badge tone="info">Starts later</Badge>
                          ) : (
                            <Badge tone="neutral">Older</Badge>
                          )}
                        </span>
                      </TableCell>
                      <TableCell numeric>
                        {Number(pace.unitsPerLaborHour)}{' '}
                        <span className="text-fg-muted">{pace.unitLabel}</span>
                      </TableCell>
                      <TableCell>{formatDate(pace.effectiveFrom)}</TableCell>
                      <TableCell className="hidden max-w-64 truncate text-fg-secondary md:table-cell">
                        {pace.note ?? ''}
                      </TableCell>
                      {data.canManage ? (
                        <TableCell>
                          <span className="flex justify-end gap-1">
                            <IconButton
                              label={`Change the ${pace.activityLabel} pace at ${pace.siteName}`}
                              icon={<Pencil aria-hidden />}
                              size="xs"
                              onClick={() =>
                                setDialog({
                                  editing: {
                                    id: pace.id,
                                    siteId: pace.siteId,
                                    activity: pace.activity,
                                    unitLabel: pace.unitLabel,
                                    unitsPerLaborHour: pace.unitsPerLaborHour,
                                    effectiveFrom: pace.effectiveFrom,
                                    note: pace.note,
                                    version: pace.version,
                                  },
                                  activity: null,
                                })
                              }
                            />
                            <IconButton
                              label={`Remove the ${pace.activityLabel} pace at ${pace.siteName}`}
                              icon={<Trash2 aria-hidden />}
                              size="xs"
                              onClick={() => setRemoving(pace)}
                            />
                          </span>
                        </TableCell>
                      ) : null}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Panel>
        );
      })}
      {dialogEl}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? null : setRemoving(null))}
        destructive
        title="Remove this pace?"
        description={
          removing
            ? `Plans that used ${Number(removing.unitsPerLaborHour)} ${removing.unitLabel} an hour at ${removing.siteName} fall back to an older pace, or ask for one.`
            : ''
        }
        confirmLabel="Remove pace"
        loading={pending === 'remove'}
        onConfirm={async () => {
          if (
            removing &&
            (await run('remove', () => removePaceAction({ paceId: removing.id }), {
              success: 'Pace removed',
            }))
          )
            setRemoving(null);
        }}
      />
    </div>
  );
}
