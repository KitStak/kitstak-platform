'use client';

/**
 * The "More" menu of a page header (docs/design/UI-NOISE.md rule 3): the header keeps its primary
 * and one secondary button, everything else goes in here as `DropdownMenuItem` children.
 */
import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

export function MoreActions({
  children,
  ariaLabel,
}: {
  readonly children: React.ReactNode;
  /** Accessible name when "More" alone is not enough. */
  readonly ariaLabel?: string;
}) {
  // Nothing allowed for this viewer: no empty menu.
  if (React.Children.toArray(children).length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" aria-label={ariaLabel}>
          More
          <ChevronDown className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[220px]">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
