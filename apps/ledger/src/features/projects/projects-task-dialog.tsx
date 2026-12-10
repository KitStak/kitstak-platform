'use client';
/**
 * "Make a task in Projects" (docs/ledger/SPEC.md 9.5): pick the project, who does it and when, and
 * Ledger makes a KitStak Projects task linked back to the invoice or the close. The task never
 * carries an amount. Used by Collections (follow ups) and the close page (close tasks).
 */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Input,
  IsoDatePicker,
  Select,
  toast,
} from '@/components/ui';
import type { ActionResult } from '@/server/actions/_action';

export interface ProjectsChoices {
  readonly projects: readonly { readonly id: string; readonly key: string; readonly name: string }[];
  readonly people: readonly { readonly id: string; readonly name: string }[];
}

export interface MadeTaskResult {
  readonly key: string;
  readonly url: string;
}

export function ProjectsTaskDialog({
  open,
  onOpenChange,
  choices,
  heading,
  description,
  initialTitle,
  initialAssigneeId = null,
  initialDueDate = null,
  submit,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly choices: ProjectsChoices;
  readonly heading: string;
  readonly description: string;
  readonly initialTitle: string;
  readonly initialAssigneeId?: string | null;
  readonly initialDueDate?: string | null;
  readonly submit: (input: {
    projectId: string;
    title: string;
    assigneeId: string | null;
    dueDate: string | null;
  }) => Promise<ActionResult<MadeTaskResult>>;
}) {
  const router = useRouter();
  const [projectId, setProjectId] = useState(
    choices.projects.length === 1 ? (choices.projects[0]?.id ?? '') : '',
  );
  const [title, setTitle] = useState(initialTitle);
  const [assigneeId, setAssigneeId] = useState(initialAssigneeId ?? '');
  const [dueDate, setDueDate] = useState<string | null>(initialDueDate);
  const [pending, start] = useTransition();
  const noProjects = choices.projects.length === 0;

  const save = () =>
    start(async () => {
      const result = await submit({ projectId, title, assigneeId: assigneeId || null, dueDate });
      if (!result.ok) return void toast.error(result.error.message);
      if (result.data.url)
        toast.successWithLink(`Task ${result.data.key} made in Projects`, {
          label: `Open ${result.data.key}`,
          href: result.data.url,
          description: 'It links back here.',
        });
      else toast.success(`Task ${result.data.key} made in Projects`, 'It links back here.');
      onOpenChange(false);
      router.refresh();
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader title={heading} description={description} />
        <DialogBody>
          {noProjects ? (
            <p className="text-sm text-fg-secondary" data-testid="projects-none">
              You can not add tasks to any project in KitStak Projects yet. Ask a project owner to give you
              edit access, then try again.
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              <Field label="Project" required>
                {({ inputId }) => (
                  <Select
                    id={inputId}
                    value={projectId || undefined}
                    onValueChange={setProjectId}
                    options={choices.projects.map((p) => ({ value: p.id, label: `${p.key} · ${p.name}` }))}
                    placeholder="Pick a project"
                  />
                )}
              </Field>
              <Field label="Task" required>
                {({ inputId }) => (
                  <Input
                    id={inputId}
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    maxLength={200}
                  />
                )}
              </Field>
              <Field label="Who does it">
                {({ inputId }) => (
                  <Select
                    id={inputId}
                    value={assigneeId || undefined}
                    onValueChange={setAssigneeId}
                    options={choices.people.map((p) => ({ value: p.id, label: p.name }))}
                    placeholder="Nobody yet"
                  />
                )}
              </Field>
              <Field label="Due">
                {({ inputId }) => <IsoDatePicker id={inputId} value={dueDate} onChange={setDueDate} />}
              </Field>
              <p className="text-xs text-fg-muted">
                The task names the invoice or month only. Amounts stay in Ledger.
              </p>
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={save}
            loading={pending}
            disabled={noProjects || !projectId || !title.trim()}
            data-testid="projects-task-save"
          >
            Make the task
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
