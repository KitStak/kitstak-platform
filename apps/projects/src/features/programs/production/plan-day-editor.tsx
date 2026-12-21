'use client';
/** Edits one build's units on one day: change the amount, move some to another day, or split it. */
import { useState, type ReactNode } from 'react';
import { shortDate } from '@kitstak/programs-engine';
import { Button, Input, Select } from '@/components/ui';
import { IsoDatePicker } from '@/components/ui/iso-date-picker';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { IsoDate } from '@/lib/program-types';
import { qtyText, type PlanBuildDTO } from '@/lib/production-plan';

export interface DayEdit {
  readonly set: (qty: number) => void;
  readonly move: (to: IsoDate, qty: number) => void;
  readonly split: (parts: number) => void;
}

const SPLIT_OPTIONS = [2, 3, 4, 5].map((n) => ({ value: String(n), label: `${n} days` }));

export function PlanDayEditor({
  build,
  day,
  qty,
  today,
  unit,
  edit,
  children,
}: {
  readonly build: PlanBuildDTO;
  readonly day: IsoDate;
  readonly qty: number;
  readonly today: IsoDate;
  readonly unit: string;
  readonly edit: DayEdit;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(String(qty));
  const [moveTo, setMoveTo] = useState<IsoDate | null>(null);
  const [moveQty, setMoveQty] = useState(String(qty));
  const [parts, setParts] = useState('2');
  const amountValue = Number(amount);
  const moveValue = Number(moveQty);
  const amountOk = amount.trim() !== '' && Number.isFinite(amountValue) && amountValue >= 0;
  const moveOk = moveTo !== null && moveTo >= today && moveValue > 0 && moveValue <= qty;

  function done(run: () => void) {
    run();
    setOpen(false);
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setAmount(String(qty));
          setMoveQty(String(qty));
          setMoveTo(null);
        }
      }}
    >
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-72 space-y-4 p-4" align="start">
        <div>
          <p className="text-sm font-semibold text-fg">{build.key}</p>
          <p className="text-xs text-fg-muted">
            {shortDate(day)} · {build.variantName ?? build.title}
          </p>
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-fg-secondary" htmlFor={`qty-${build.id}-${day}`}>
            {`Units this day (${unit})`}
          </label>
          <div className="flex gap-2">
            <Input
              id={`qty-${build.id}-${day}`}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="tabular-nums"
            />
            <Button size="sm" disabled={!amountOk} onClick={() => done(() => edit.set(amountValue))}>
              Set
            </Button>
          </div>
        </div>
        {qty > 0 && (
          <div className="space-y-1.5 border-t border-border-subtle pt-3">
            <p className="text-xs font-medium text-fg-secondary">Move to another day</p>
            <div className="flex gap-2">
              <IsoDatePicker
                aria-label="Move to"
                value={moveTo}
                onChange={(value) => setMoveTo(value as IsoDate | null)}
              />
              <Input
                aria-label="Units to move"
                inputMode="decimal"
                value={moveQty}
                onChange={(e) => setMoveQty(e.target.value)}
                className="w-20 tabular-nums"
              />
            </div>
            {moveTo !== null && moveTo < today && (
              <p className="text-xs text-danger-text">Pick today or a later day.</p>
            )}
            <Button
              size="sm"
              variant="secondary"
              disabled={!moveOk}
              onClick={() => done(() => edit.move(moveTo!, moveValue))}
            >
              {moveOk ? `Move ${qtyText(moveValue)} to ${shortDate(moveTo!)}` : 'Move'}
            </Button>
          </div>
        )}
        {qty > 0 && (
          <div className="space-y-1.5 border-t border-border-subtle pt-3">
            <p className="text-xs font-medium text-fg-secondary">Split over the next open days</p>
            <div className="flex gap-2">
              <Select
                aria-label="Days"
                value={parts}
                onValueChange={setParts}
                options={SPLIT_OPTIONS}
                size="sm"
              />
              <Button size="sm" variant="secondary" onClick={() => done(() => edit.split(Number(parts)))}>
                Split
              </Button>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
