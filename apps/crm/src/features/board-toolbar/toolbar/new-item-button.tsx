'use client';

/** The board's one primary button: "New deal", with "New group" and "Import" behind its arrow. */
import { FolderPlus, Plus, Upload } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  SplitButton,
} from '@/components/ui';
import { pluralOf } from '@/lib/plural';

export interface NewItemButtonProps {
  readonly noun: string;
  readonly creating: boolean;
  readonly onNewItem: () => void;
  readonly onNewGroup: () => void;
  readonly onImport: () => void;
}

export function NewItemButton({ noun, creating, onNewItem, onNewGroup, onImport }: NewItemButtonProps) {
  const singular = noun.toLowerCase();
  const nouns = pluralOf(singular);
  return (
    <SplitButton
      onClick={onNewItem}
      loading={creating}
      leadingIcon={<Plus aria-hidden />}
      menuLabel={`More ways to add ${nouns}`}
      className="shrink-0"
      renderMenu={(trigger) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60" data-testid="new-item-menu">
            <DropdownMenuItem icon={<FolderPlus aria-hidden />} onSelect={onNewGroup} data-testid="new-group">
              New group of {nouns}
            </DropdownMenuItem>
            <DropdownMenuItem icon={<Upload aria-hidden />} onSelect={onImport}>
              Import {nouns}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    >
      <span data-testid="new-item">
        New<span className="max-sm:sr-only"> {singular}</span>
      </span>
    </SplitButton>
  );
}
