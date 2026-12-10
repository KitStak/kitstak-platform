'use client';
/**
 * Time off types (docs/crew/SPEC.md 4.8 and 5.5): Paid time off, Sick and Unpaid to start. Paid types
 * get their own hours column in the payroll file; a type that uses a balance takes hours out of it when
 * a request is approved.
 */
import { useState } from 'react';
import { Archive, Pencil, Plus } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Badge, Button, Checkbox, ConfirmDialog, IconButton, Input } from '@/components/ui';
import { archiveTimeOffTypeAction, saveTimeOffTypeAction } from '@/server/actions/attendance';
import type { TimeOffTypeDto } from '@/server/domain/time-off-balances';
import { useRun } from '@/features/people/bits';

const COLORS = ['#2563eb', '#d97706', '#64748b', '#16a34a', '#9333ea', '#db2777'] as const;

function TypeForm({ row, onDone }: { readonly row: TimeOffTypeDto | null; readonly onDone: () => void }) {
  const { run, pending, fields } = useRun();
  const [code, setCode] = useState(row?.code ?? '');
  const [name, setName] = useState(row?.name ?? '');
  const [paid, setPaid] = useState(row?.paid ?? true);
  const [usesBalance, setUsesBalance] = useState(row?.usesBalance ?? true);
  const [color, setColor] = useState<string>(row?.color ?? COLORS[3]);
  return (
    <form
      className="flex flex-wrap items-center gap-2 py-1.5"
      onSubmit={async (event) => {
        event.preventDefault();
        const done = await run(
          'save',
          () =>
            saveTimeOffTypeAction({
              id: row?.id ?? null,
              code,
              name,
              paid,
              usesBalance,
              color,
              version: row?.version ?? null,
            }),
          { success: row ? 'Saved' : 'Kind of time off added' },
        );
        if (done) onDone();
      }}
    >
      <Input
        aria-label="Code"
        placeholder="Code, like BEREAVE"
        value={code}
        maxLength={12}
        invalid={Boolean(fields.code)}
        onChange={(event) => setCode(event.target.value.toUpperCase())}
        containerClassName="w-36"
        data-testid="type-code"
      />
      <Input
        aria-label="Name"
        placeholder="Name, like Bereavement"
        value={name}
        maxLength={60}
        invalid={Boolean(fields.name)}
        onChange={(event) => setName(event.target.value)}
        containerClassName="w-56"
        data-testid="type-name"
      />
      <Checkbox label="Paid" checked={paid} onCheckedChange={(on) => setPaid(on === true)} />
      <Checkbox
        label="Uses a balance"
        checked={usesBalance}
        onCheckedChange={(on) => setUsesBalance(on === true)}
      />
      <span className="flex items-center gap-1" role="radiogroup" aria-label="Color">
        {COLORS.map((swatch) => (
          <button
            key={swatch}
            type="button"
            role="radio"
            aria-checked={color === swatch}
            aria-label={`Color ${swatch}`}
            onClick={() => setColor(swatch)}
            className={`size-5 rounded-full ring-offset-2 ring-offset-panel focus-visible:outline-2 focus-visible:outline-focus ${color === swatch ? 'ring-2 ring-fg' : ''}`}
            style={{ background: swatch }}
          />
        ))}
      </span>
      <Button
        type="submit"
        size="sm"
        variant="secondary"
        loading={pending === 'save'}
        disabled={!code.trim() || !name.trim()}
        data-testid="type-save"
      >
        {row ? 'Save' : 'Add'}
      </Button>
      <Button size="sm" variant="ghost" onClick={onDone}>
        Cancel
      </Button>
    </form>
  );
}

function TypeLine({ row, canArchive }: { readonly row: TimeOffTypeDto; readonly canArchive: boolean }) {
  const { run, pending } = useRun();
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  if (editing) return <TypeForm row={row} onDone={() => setEditing(false)} />;
  return (
    <li className="flex flex-wrap items-center gap-2 py-1.5" data-testid="time-off-type-row">
      <span
        aria-hidden
        className="size-3 rounded-full"
        style={{ background: row.color ?? 'var(--color-border-strong)' }}
      />
      <span className="w-20 font-mono text-xs text-fg-secondary">{row.code}</span>
      <span className="flex-1 text-sm text-fg">{row.name}</span>
      <Badge tone={row.paid ? 'success' : 'neutral'}>{row.paid ? 'Paid' : 'Unpaid'}</Badge>
      {row.usesBalance ? <Badge tone="info">Uses a balance</Badge> : null}
      <IconButton
        size="sm"
        label={`Change ${row.name}`}
        icon={<Pencil aria-hidden />}
        onClick={() => setEditing(true)}
      />
      {canArchive ? (
        <IconButton
          size="sm"
          label={`Archive ${row.name}`}
          icon={<Archive aria-hidden />}
          onClick={() => setArchiving(true)}
        />
      ) : null}
      <ConfirmDialog
        open={archiving}
        onOpenChange={setArchiving}
        destructive
        title={`Archive ${row.name}?`}
        description="Nobody can ask for it any more. Time off already approved and balances stay as they are."
        confirmLabel="Archive"
        loading={pending === 'archive'}
        onConfirm={async () => {
          if (
            await run('archive', () => archiveTimeOffTypeAction({ typeId: row.id }), { success: 'Archived' })
          )
            setArchiving(false);
        }}
      />
    </li>
  );
}

export function TimeOffTypesPanel({ types }: { readonly types: readonly TimeOffTypeDto[] }) {
  const [adding, setAdding] = useState(false);
  return (
    <section id="time-off-types" className="scroll-mt-20">
      <Panel
        title="Time off types"
        action={
          adding ? null : (
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<Plus aria-hidden />}
              onClick={() => setAdding(true)}
              data-testid="type-add"
            >
              Add a kind
            </Button>
          )
        }
      >
        <p className="mb-2 text-sm text-fg-secondary">
          Paid kinds get their own hours column in the payroll file. Kinds that use a balance take the hours
          out when time off is approved.
        </p>
        <ul className="divide-y divide-border-subtle" data-testid="time-off-types">
          {types.map((row) => (
            <TypeLine key={row.id} row={row} canArchive={types.length > 1} />
          ))}
        </ul>
        {adding ? <TypeForm row={null} onDone={() => setAdding(false)} /> : null}
      </Panel>
    </section>
  );
}
