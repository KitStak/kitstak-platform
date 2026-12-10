'use client';
/**
 * Settings, Close checklist (SPEC 4.11): the shop's own month end tasks. Each has an owner and a
 * due day of the next month, shows on every month's close checklist, and must be ticked done
 * before the month closes. Switched off rows stay in past months as they were.
 */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowDown, ArrowUp, Pencil, Plus } from 'lucide-react';
import {
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  IconButton,
  Input,
  Select,
  Switch,
  toast,
} from '@/components/ui';
import {
  moveCloseTemplateAction,
  saveCloseTemplateAction,
  setCloseTemplateActiveAction,
} from '@/server/actions/close';
import type { CloseTemplateRow } from '@/server/domain/close-template';

const ordinal = (day: number): string => {
  if (day % 100 >= 11 && day % 100 <= 13) return `${day}th`;
  const suffix = day % 10 === 1 ? 'st' : day % 10 === 2 ? 'nd' : day % 10 === 3 ? 'rd' : 'th';
  return `${day}${suffix}`;
};

export function CloseTemplateEditor({
  rows,
  people,
  canManage,
}: {
  readonly rows: readonly CloseTemplateRow[];
  readonly people: readonly { readonly id: string; readonly name: string }[];
  readonly canManage: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<CloseTemplateRow | 'new' | null>(null);
  const [pending, start] = useTransition();
  const run = (work: () => Promise<{ ok: boolean; error?: { message: string } }>) =>
    start(async () => {
      const result = await work();
      if (!result.ok) return void toast.error(result.error?.message ?? 'That did not work.');
      router.refresh();
    });
  const active = rows.filter((row) => row.active);
  return (
    <div className="flex flex-col gap-4" data-testid="close-template">
      <p className="text-sm text-fg-secondary">
        The jobs your shop does at every month end, beyond what Ledger checks on its own. Each one shows on
        the month&apos;s close checklist with its owner and due date, and the month cannot close until it is
        ticked done.
      </p>
      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border-subtle px-4 py-6 text-center text-sm text-fg-secondary">
          No tasks yet. Try &ldquo;Send the owner the month&apos;s numbers&rdquo; on the 5th, or &ldquo;Count
          the petty cash&rdquo; on the 2nd.
        </p>
      ) : (
        <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle">
          {rows.map((row) => {
            const index = active.indexOf(row);
            return (
              <li
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                data-testid="close-template-row"
              >
                <span className="min-w-0">
                  <span
                    className={`block font-medium ${row.active ? 'text-fg' : 'text-fg-muted line-through'}`}
                  >
                    {row.title}
                  </span>
                  <span className="block text-xs text-fg-muted">
                    {row.ownerName ? `For ${row.ownerName}` : 'For anyone who closes'}, due the{' '}
                    {ordinal(row.dueDay)} of the next month
                  </span>
                </span>
                <span className="flex items-center gap-1">
                  {!row.active ? <Badge>Off</Badge> : null}
                  {canManage ? (
                    <>
                      {row.active ? (
                        <>
                          <IconButton
                            label="Move up"
                            icon={<ArrowUp aria-hidden />}
                            size="sm"
                            disabled={pending || index <= 0}
                            onClick={() =>
                              run(() => moveCloseTemplateAction({ id: row.id, direction: 'up' }))
                            }
                          />
                          <IconButton
                            label="Move down"
                            icon={<ArrowDown aria-hidden />}
                            size="sm"
                            disabled={pending || index === active.length - 1}
                            onClick={() =>
                              run(() => moveCloseTemplateAction({ id: row.id, direction: 'down' }))
                            }
                          />
                        </>
                      ) : null}
                      <IconButton
                        label={`Change ${row.title}`}
                        icon={<Pencil aria-hidden />}
                        size="sm"
                        onClick={() => setEditing(row)}
                      />
                      <Switch
                        checked={row.active}
                        disabled={pending}
                        aria-label={row.active ? `Turn off ${row.title}` : `Turn on ${row.title}`}
                        onCheckedChange={(value) =>
                          run(() => setCloseTemplateActiveAction({ id: row.id, active: value === true }))
                        }
                      />
                    </>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {canManage ? (
        <Button
          leadingIcon={<Plus aria-hidden />}
          className="self-start"
          onClick={() => setEditing('new')}
          data-testid="close-template-add"
        >
          Add a task
        </Button>
      ) : (
        <p className="text-sm text-fg-muted">An owner or admin changes this list.</p>
      )}
      {editing ? (
        <TemplateDialog
          key={editing === 'new' ? 'new' : editing.id}
          row={editing === 'new' ? null : editing}
          people={people}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

function TemplateDialog({
  row,
  people,
  onClose,
}: {
  readonly row: CloseTemplateRow | null;
  readonly people: readonly { readonly id: string; readonly name: string }[];
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(row?.title ?? '');
  const [owner, setOwner] = useState(row?.ownerId ?? '');
  const [dueDay, setDueDay] = useState(String(row?.dueDay ?? 5));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const result = await saveCloseTemplateAction({
        id: row?.id ?? null,
        title,
        ownerId: owner || null,
        dueDay,
      });
      if (!result.ok) {
        setErrors(result.error.fields ?? {});
        return void toast.error(result.error.message);
      }
      toast.success(row ? 'Task saved' : 'Task added. It shows on every month still open.');
      onClose();
      router.refresh();
    });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm">
        <DialogHeader
          title={row ? 'Change the task' : 'Add a month end task'}
          description="It shows on the close checklist of every month that is still open."
        />
        <DialogBody>
          <div className="flex flex-col gap-3">
            <Field label="Task" required error={errors.title}>
              {({ inputId }) => (
                <Input
                  id={inputId}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  maxLength={160}
                  placeholder="Send the owner the month's numbers"
                  autoFocus
                  data-testid="template-title"
                />
              )}
            </Field>
            <Field label="Who does it" error={errors.ownerId}>
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={owner || undefined}
                  onValueChange={setOwner}
                  options={people.map((person) => ({ value: person.id, label: person.name }))}
                  placeholder="Anyone who closes"
                />
              )}
            </Field>
            <Field label="Due day of the next month" hint="1 to 28" error={errors.dueDay}>
              {({ inputId }) => (
                <Input
                  id={inputId}
                  value={dueDay}
                  onChange={(event) => setDueDay(event.target.value)}
                  inputMode="numeric"
                  className="w-24 tabular-nums"
                />
              )}
            </Field>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={pending} disabled={!title.trim()} data-testid="template-save">
            {row ? 'Save' : 'Add task'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
