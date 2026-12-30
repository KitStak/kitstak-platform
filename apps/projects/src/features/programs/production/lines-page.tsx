'use client';
/** The program's production lines: what each can make a day, its days, and the builds on it. */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, ConfirmDialog, EmptyState, toast } from '@/components/ui';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '@/components/ui/table';
import { useLines, useVariants } from '@/lib/hooks/use-programs';
import { qk } from '@/lib/query-keys';
import { retireLineAction } from '@/server/actions/production-lines';
import type { LineDTO } from '@/server/domain/programs/lines';
import { WEEKDAY_SHORT, WEEK_ORDER } from '../editors/schedule-model';
import { useCurrentProgram } from '../program-context';
import { LineDialog } from './line-dialog';

type Result<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } };

const number = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 1 });

function daysText(days: readonly number[] | null): string {
  if (!days) return 'Program days';
  return WEEK_ORDER.filter((d) => days.includes(d))
    .map((d) => WEEKDAY_SHORT[d])
    .join(' · ');
}

export function LinesPage({ initial }: { readonly initial: readonly LineDTO[] }) {
  const { key, program, capabilities } = useCurrentProgram();
  const queryClient = useQueryClient();
  const lines = useLines(key, { initialData: [...initial] }).data ?? initial;
  const variants = useVariants(key).data ?? [];
  const [editing, setEditing] = useState<LineDTO | 'new' | null>(null);
  const [retiring, setRetiring] = useState<LineDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = capabilities.canEdit;
  const unit = program.settings.unitPlural;
  const active = lines.filter((l) => l.status === 'active');
  const retired = lines.filter((l) => l.status === 'retired');
  const variantName = new Map(variants.map((v) => [v.id, v.name]));
  const refresh = () => queryClient.invalidateQueries({ queryKey: qk.program(key) });

  async function retire(line: LineDTO) {
    setBusy(true);
    const result = (await retireLineAction({ key, id: line.id, version: line.version })) as Result<{
      unassigned: number;
    }>;
    setBusy(false);
    setRetiring(null);
    if (!result.ok) {
      toast.error("Couldn't retire the line", result.error.message);
      return;
    }
    toast.success(`Retired ${line.name}`);
    await refresh();
  }

  return (
    <div className="mx-auto w-full max-w-[1240px] space-y-6 px-4 py-6 sm:px-6">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-fg">Production lines</h2>
        {canEdit && active.length > 0 && <Button onClick={() => setEditing('new')}>Add line</Button>}
      </div>

      {active.length === 0 ? (
        <EmptyState
          title="No production lines yet"
          actions={canEdit ? <Button onClick={() => setEditing('new')}>Add line</Button> : undefined}
        />
      ) : (
        <Table aria-label="Production lines">
          <TableHead>
            <TableRow>
              <TableHeaderCell>Line</TableHeaderCell>
              <TableHeaderCell>Work days</TableHeaderCell>
              <TableHeaderCell numeric>Rate an hour</TableHeaderCell>
              <TableHeaderCell numeric>A day</TableHeaderCell>
              <TableHeaderCell numeric>Changeover</TableHeaderCell>
              <TableHeaderCell>Variants</TableHeaderCell>
              <TableHeaderCell numeric>Open builds</TableHeaderCell>
              {canEdit && <TableHeaderCell className="w-px" />}
            </TableRow>
          </TableHead>
          <TableBody>
            {active.map((line) => (
              <TableRow key={line.id}>
                <TableCell className="font-medium text-fg">{line.name}</TableCell>
                <TableCell>{daysText(line.workingDays)}</TableCell>
                <TableCell numeric>
                  {line.ratePerHour === null ? 'Not set' : number(line.ratePerHour)}
                </TableCell>
                <TableCell numeric>
                  {line.dailyCapacity === null ? 'Not set' : `${number(line.dailyCapacity)} ${unit}`}
                </TableCell>
                <TableCell numeric>{line.changeoverMinutes} min</TableCell>
                <TableCell>
                  {line.variantIds.length === 0
                    ? 'All'
                    : line.variantIds.map((id) => variantName.get(id) ?? 'Removed').join(' · ')}
                </TableCell>
                <TableCell numeric>{line.openBuilds}</TableCell>
                {canEdit && (
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(line)}>
                        Edit
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setRetiring(line)}>
                        Retire
                      </Button>
                    </div>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {retired.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-fg">Retired</h3>
          <p className="text-sm text-fg-secondary">{retired.map((l) => l.name).join(' · ')}</p>
        </section>
      )}

      {editing && (
        <LineDialog
          key={editing === 'new' ? 'new' : `${editing.id}:${editing.version}`}
          programKey={key}
          line={editing === 'new' ? null : editing}
          open
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
          variants={variants}
          programDays={program.calendar.workingDays}
          unit={unit}
          onSaved={() => void refresh()}
        />
      )}
      <ConfirmDialog
        open={retiring !== null}
        onOpenChange={(open) => {
          if (!open) setRetiring(null);
        }}
        title={retiring ? `Retire ${retiring.name}?` : 'Retire this line?'}
        description={
          retiring && retiring.openBuilds > 0
            ? `${retiring.openBuilds} open ${retiring.openBuilds === 1 ? 'build loses' : 'builds lose'} this line and will need a new one.`
            : undefined
        }
        confirmLabel="Retire"
        destructive
        loading={busy}
        onConfirm={() => retiring && void retire(retiring)}
      />
    </div>
  );
}
