'use client';
/** What a place needs, as chips with a remove button, and an Add button (templates page, schedule shift dialog). */
import { useState } from 'react';
import { BadgeCheck, ListChecks, ShieldPlus, X } from 'lucide-react';
import { Button } from '@/components/ui';
import { removeRequirementAction } from '@/server/actions/skills';
import type { RequirementDto, TargetNeedsDto } from '@/server/domain/skills-reads';
import type { RequirementTarget } from '@/lib/certs';
import { useRun } from '@/features/people/bits';
import { RequirementDialog } from './skill-dialogs';

export function NeedsChips({
  target,
  needs,
  lists,
  canEdit,
}: {
  readonly target: { readonly type: RequirementTarget; readonly id: string; readonly name: string };
  readonly needs: readonly RequirementDto[];
  readonly lists: Pick<TargetNeedsDto, 'types' | 'skills'>;
  readonly canEdit: boolean;
}) {
  const { run, pending } = useRun();
  const [adding, setAdding] = useState(false);
  if (needs.length === 0 && !canEdit) return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5" data-testid="needs-chips">
      {needs.map((need) => (
        <span
          key={need.id}
          className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-sunken py-0.5 pl-2 pr-1 text-xs text-fg"
        >
          {need.certTypeId ? (
            <BadgeCheck aria-hidden className="size-3.5 text-icon" />
          ) : (
            <ListChecks aria-hidden className="size-3.5 text-icon" />
          )}
          Needs {need.needs}
          {canEdit ? (
            <button
              type="button"
              aria-label={`Take ${need.needs} off ${target.name}`}
              disabled={pending === need.id}
              onClick={() =>
                void run(need.id, () => removeRequirementAction({ requirementId: need.id }), {
                  success: 'Taken off',
                })
              }
              className="rounded-full p-0.5 text-icon hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <X aria-hidden className="size-3" />
            </button>
          ) : null}
        </span>
      ))}
      {canEdit ? (
        <Button
          size="xs"
          variant="ghost"
          leadingIcon={<ShieldPlus aria-hidden />}
          onClick={() => setAdding(true)}
          data-testid="needs-add"
        >
          {needs.length === 0 ? 'Needs a card or skill?' : 'Add'}
        </Button>
      ) : null}
      {adding ? (
        <RequirementDialog
          target={target}
          types={lists.types}
          skills={lists.skills}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </span>
  );
}
