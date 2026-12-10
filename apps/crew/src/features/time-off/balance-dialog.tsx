'use client';
/** Set or adjust one person's balance (payroll, docs/crew/SPEC.md 4.8). Crew writes the difference to the ledger. */
import { useState } from 'react';
import { Scale } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Input,
  Select,
  ToggleGroup,
} from '@/components/ui';
import { setBalanceAction } from '@/server/actions/attendance';
import type { TimeOffTypeDto } from '@/server/domain/time-off-balances';
import { useRun } from '@/features/people/bits';
import { balanceText, hoursToMinutes } from '@/lib/time-off';

export interface BalanceTarget {
  readonly personId: string;
  readonly name: string;
  readonly typeId: string;
  /** Balance minutes per type id. */
  readonly minutes: Readonly<Record<string, number>>;
}

export function BalanceDialog({
  target,
  types,
  onClose,
}: {
  readonly target: BalanceTarget;
  readonly types: readonly TimeOffTypeDto[];
  readonly onClose: () => void;
}) {
  const { run, pending, fields } = useRun();
  const [typeId, setTypeId] = useState(target.typeId);
  const [mode, setMode] = useState<'set' | 'adjust'>('set');
  const [hours, setHours] = useState('');
  const [note, setNote] = useState('');
  const current = target.minutes[typeId] ?? 0;
  const minutes = hoursToMinutes(hours);
  const after = minutes === null ? null : mode === 'set' ? minutes : current + minutes;
  const save = async () => {
    if (minutes === null) return;
    const done = await run(
      'balance',
      () =>
        setBalanceAction({
          personId: target.personId,
          typeId,
          mode,
          hours: minutes / 60,
          note: note || null,
        }),
      { success: 'Balance saved' },
    );
    if (done) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="sm" data-testid="balance-dialog">
        <DialogHeader
          title={`${target.name}: balance`}
          description="Every change is kept in the ledger with your name, so the balance can always be explained."
        />
        <DialogBody className="flex flex-col gap-3">
          <Field label="Kind of time off">
            {({ inputId }) => (
              <Select
                id={inputId}
                value={typeId}
                onValueChange={setTypeId}
                options={types.map((type) => ({ value: type.id, label: type.name }))}
              />
            )}
          </Field>
          <ToggleGroup
            label="What to do"
            value={mode}
            onValueChange={setMode}
            options={[
              { value: 'set', label: 'Set the balance to' },
              { value: 'adjust', label: 'Add or take away' },
            ]}
          />
          <Field
            label={mode === 'set' ? 'New balance in hours' : 'Hours to add (a minus sign takes away)'}
            required
            error={fields.hours ?? null}
            hint={`Now: ${balanceText(current)}.${after !== null ? ` After: ${balanceText(after)}.` : ''}`}
          >
            {({ inputId, invalid }) => (
              <Input
                id={inputId}
                inputMode="decimal"
                invalid={invalid}
                value={hours}
                onChange={(event) => setHours(event.target.value)}
                placeholder={mode === 'set' ? '40' : '8 or -4'}
                data-testid="balance-hours"
              />
            )}
          </Field>
          <Field label="Note (optional)">
            {({ inputId }) => (
              <Input
                id={inputId}
                value={note}
                maxLength={500}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Like: carried over from last year"
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={pending === 'balance'}
            disabled={minutes === null || hours.trim() === ''}
            onClick={() => void save()}
            leadingIcon={<Scale aria-hidden />}
            data-testid="balance-save"
          >
            Save the balance
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
