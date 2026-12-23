'use client';
/** Planner edits for one work order: its number, the customer date, the line and the hold with its reason. */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Checkbox, Field, Input, IsoDatePicker, Select, Textarea, toast } from '@/components/ui';
import { qk } from '@/lib/query-keys';
import { updateWorkOrderAction } from '@/server/actions/work-orders';
import type { WorkOrderDetailDTO } from '@/server/domain/programs/work-orders';

const NONE = 'none';
const MIXED = 'mixed';

type Result<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } };

export function WorkOrderEditor({
  data,
  onMoved,
}: {
  readonly data: WorkOrderDetailDTO;
  readonly onMoved: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const { row } = data;
  const [ref, setRef] = useState(row.ref ?? '');
  const [due, setDue] = useState<string | null>(row.hasCustomerDate ? row.dueDate : null);
  const [held, setHeld] = useState(data.heldFlag);
  const [reason, setReason] = useState(row.holdReason ?? '');
  const startLine = data.mixedLines ? MIXED : (data.line?.id ?? NONE);
  const [lineId, setLineId] = useState(startLine);
  const [busy, setBusy] = useState(false);
  const open = row.status === 'planned' || row.status === 'building' || row.status === 'hold';

  const patch = {
    ...(ref.trim() !== (row.ref ?? '') ? { workOrderRef: ref.trim() || null } : {}),
    ...(due !== (row.hasCustomerDate ? row.dueDate : null) ? { customerDueOn: due } : {}),
    ...(open && held !== data.heldFlag ? { held } : {}),
    ...(open && lineId !== startLine && lineId !== MIXED ? { lineId: lineId === NONE ? null : lineId } : {}),
    ...(open && held && reason.trim() !== (row.holdReason ?? '')
      ? { held, holdReason: reason.trim() || null }
      : {}),
  };
  const changed = Object.keys(patch).length > 0;

  async function save() {
    setBusy(true);
    const result = (await updateWorkOrderAction({
      key: data.key,
      id: row.id,
      buildIds: [...row.buildIds],
      patch,
    })) as Result<{ id: string }>;
    setBusy(false);
    if (!result.ok) {
      toast.error("Couldn't save the work order", result.error.message);
      return;
    }
    await queryClient.invalidateQueries({ queryKey: qk.program(data.key) });
    toast.success(`Saved ${ref.trim() || row.number}`);
    if (result.data.id !== row.id) onMoved(result.data.id);
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !busy) void save();
      }}
    >
      <Field label="Work order number">
        {({ inputId }) => (
          <Input id={inputId} value={ref} maxLength={64} onChange={(event) => setRef(event.target.value)} />
        )}
      </Field>
      <Field label="Customer deadline">
        {({ inputId }) => <IsoDatePicker id={inputId} value={due} onChange={setDue} clearable />}
      </Field>
      {open && (data.lines.length > 0 || data.line) && (
        <Field label="Production line">
          {({ inputId }) => (
            <Select
              id={inputId}
              value={lineId}
              onValueChange={setLineId}
              options={[
                ...(data.mixedLines ? [{ value: MIXED, label: 'Several lines', disabled: true }] : []),
                { value: NONE, label: 'Not assigned' },
                ...data.lines.map((l) => ({
                  value: l.id,
                  label: l.canBuild ? l.name : `${l.name} · cannot build this`,
                  disabled: !l.canBuild,
                })),
              ]}
            />
          )}
        </Field>
      )}
      {open && (
        <div className="space-y-2">
          <Checkbox label="On hold" checked={held} onCheckedChange={(value) => setHeld(value === true)} />
          {data.statusHold && !held && (
            <p className="text-xs text-warning-text">
              A build is on hold by its status. Change that build status to release it.
            </p>
          )}
          {held && (
            <Field label="Reason">
              {({ inputId }) => (
                <Textarea
                  id={inputId}
                  rows={2}
                  maxLength={500}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              )}
            </Field>
          )}
        </div>
      )}
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={!changed || busy}>
          Save
        </Button>
      </div>
    </form>
  );
}
