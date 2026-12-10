'use client';

/**
 * Board header (BT-001…006): icon, inline-editable name, info popover (description, place,
 * owners), favorite star, and the right cluster: Invite, "…" and the one primary button.
 */
import { useState } from 'react';
import { Star, UserPlus } from 'lucide-react';
import { Button, Tooltip, cn } from '@/components/ui';
import { EntityIcon } from '@/features/shell/entity-icon';
import type { BoardDto, UserSummaryDto } from '@/server/services/contracts/dto';
import type { BoardCommands } from '../hooks/use-board-commands';
import { BoardInfoButton, type BoardLocation } from './board-info';
import { InlineText } from './inline-text';
import { countOf } from '@/lib/plural';

export interface BoardHeaderProps {
  readonly orgSlug: string;
  readonly board: BoardDto;
  readonly users: readonly UserSummaryDto[];
  readonly totalItems: number;
  readonly location: BoardLocation;
  readonly commands: BoardCommands;
  readonly collapsed: boolean;
  readonly editingName: boolean;
  readonly onEditingNameChange: (editing: boolean) => void;
  readonly onShare: () => void;
  readonly onSettings: () => void;
  /** The one primary action ("New deal"); absent while the empty state offers it. */
  readonly primary?: React.ReactNode;
  /** The "…" menu. */
  readonly menu: React.ReactNode;
}

export function BoardHeader(props: BoardHeaderProps) {
  const { board, users, commands, collapsed } = props;
  const [pop, setPop] = useState(false);
  const memberCount = board.members.filter((member) =>
    users.some((user) => user.id === member.userId),
  ).length;
  const canEdit = board.canEdit;

  const star = () => {
    if (!commands.isFavorite) {
      setPop(true);
      window.setTimeout(() => setPop(false), 260);
    }
    commands.toggleFavorite();
  };

  return (
    <header
      data-testid="board-header"
      data-collapsed={collapsed || undefined}
      className={cn('flex flex-col px-8 max-md:px-4', collapsed ? 'pt-2 pb-1' : 'pt-3 pb-1')}
    >
      <div className="group/title flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <span
            className="mr-1 flex size-8 shrink-0 items-center justify-center rounded-md bg-muted max-sm:hidden"
            aria-hidden
          >
            <EntityIcon type="board" boardKind={board.kind} className="size-[18px]" />
          </span>
          <h1 className="flex min-w-0 items-center text-xl font-medium text-fg" data-testid="board-title">
            <InlineText
              value={board.name}
              onCommit={commands.rename}
              label="Board name"
              required
              disabled={!canEdit}
              editing={props.editingName}
              onEditingChange={props.onEditingNameChange}
              testId="board-name"
              className={cn('h-9 leading-9', collapsed && 'h-8 text-lg leading-8')}
            />
          </h1>
          <BoardInfoButton
            board={board}
            users={users}
            location={props.location}
            totalItems={props.totalItems}
            orgSlug={props.orgSlug}
            onSaveDescription={commands.setDescription}
            onOpenSettings={props.onSettings}
          />
          <Tooltip content={commands.isFavorite ? 'Remove from favorites' : 'Add to favorites'}>
            <button
              type="button"
              aria-label={commands.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
              aria-pressed={commands.isFavorite}
              data-testid="board-favorite"
              onClick={star}
              className={cn(
                'inline-flex size-7 shrink-0 items-center justify-center rounded-sm transition-[opacity,background-color,color] duration-[var(--duration-fast)] ease-out',
                'hover:bg-hover active:bg-pressed focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
                commands.isFavorite
                  ? 'text-[var(--label-yellow)] opacity-100'
                  : 'text-icon opacity-0 group-hover/title:opacity-100 max-md:opacity-100',
              )}
            >
              <Star
                aria-hidden
                className={cn(
                  'size-[18px] transition-transform duration-[250ms] ease-[var(--ease-emphasized)] motion-reduce:transition-none',
                  pop && 'scale-125',
                )}
                fill={commands.isFavorite ? 'currentColor' : 'none'}
              />
            </button>
          </Tooltip>
        </div>
        <div className="flex shrink-0 items-center gap-2" data-testid="board-header-actions">
          <Button
            variant="secondary"
            size="md"
            leadingIcon={<UserPlus aria-hidden />}
            onClick={props.onShare}
            data-testid="board-invite"
          >
            <span className="max-sm:sr-only">Invite</span>
            {memberCount ? (
              <span
                className="text-fg-muted tabular-nums max-sm:hidden"
                aria-label={`${countOf(memberCount, 'member')} now`}
              >
                / {memberCount}
              </span>
            ) : null}
          </Button>
          {props.menu}
          {props.primary}
        </div>
      </div>
    </header>
  );
}
