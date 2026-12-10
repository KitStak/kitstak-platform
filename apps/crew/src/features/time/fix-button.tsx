'use client';
/** Small buttons that open the fix dialog from a server rendered time card (src/features/clock/time-card.tsx). */
import { useState } from 'react';
import { MoreHorizontal, Pencil, Plus, Trash2, Wrench } from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
} from '@/components/ui';
import { FixDialog, type FixTarget } from './fix-dialog';

type Areas = readonly { readonly id: string; readonly name: string }[];

/** "Add a punch" for a day, or "Fix: add clock out" when an exception names the missing punch. */
export function AddPunchButton({
  target,
  areas,
  label,
  primary = false,
  testId,
}: {
  readonly target: FixTarget;
  readonly areas: Areas;
  readonly label: string;
  readonly primary?: boolean;
  readonly testId?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant={primary ? 'primary' : 'secondary'}
        leadingIcon={primary ? <Wrench aria-hidden /> : <Plus aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid={testId ?? 'fix-add'}
      >
        {label}
      </Button>
      {open ? <FixDialog target={target} areas={areas} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Change or remove one punch. */
export function PunchFixMenu({
  target,
  areas,
}: {
  readonly target: Omit<FixTarget, 'action'>;
  readonly areas: Areas;
}) {
  const [action, setAction] = useState<'change' | 'void' | null>(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            label={`Fix ${target.punch?.label ?? 'punch'} at ${target.punch?.time ?? ''}`}
            icon={<MoreHorizontal aria-hidden />}
            size="sm"
            data-testid="punch-fix-menu"
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setAction('change')} data-testid="punch-fix-change">
            <Pencil aria-hidden className="size-4" />
            Change time or area
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setAction('void')} data-testid="punch-fix-void">
            <Trash2 aria-hidden className="size-4" />
            Remove this punch
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {action ? (
        <FixDialog target={{ ...target, action }} areas={areas} onClose={() => setAction(null)} />
      ) : null}
    </>
  );
}

/** Opens the change dialog for one punch, like the one that came in out of order. */
export function ChangePunchButton({
  target,
  areas,
  label,
  testId,
}: {
  readonly target: Omit<FixTarget, 'action'>;
  readonly areas: Areas;
  readonly label: string;
  readonly testId?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        leadingIcon={<Wrench aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid={testId ?? 'fix-change'}
      >
        {label}
      </Button>
      {open ? (
        <FixDialog target={{ ...target, action: 'change' }} areas={areas} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}
