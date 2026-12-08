// @vitest-environment jsdom
/**
 * F-30 (regression from PR #87): Locations showed only a "More" menu, no "New location". The global
 * "one primary on screen" CSS rule hid the header primary whenever anything brand-coloured sat inside
 * a list empty state. These tests evaluate the real rule from globals.css against rendered markup.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/locations',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { emptyStateCarriesNewLocation } from '@/components/locations/locations-page';

afterEach(cleanup);

/** The selector of the globals.css rule that hides the header primary. */
function hideRuleSelector(): string {
  const css = fs.readFileSync(path.join(process.cwd(), 'src/app/globals.css'), 'utf8');
  const rule = [...css.matchAll(/([^{}]+)\{\s*display:\s*none;\s*\}/g)]
    .map((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim())
    .find((selector) => selector.includes("[data-slot='page-primary']"));
  if (!rule) throw new Error('page-primary rule not found in globals.css');
  return rule.replace(/\s+/g, ' ');
}

const hidden = (el: Element): boolean => el.matches(hideRuleSelector());

const newLocation = (
  <Button variant="primary" type="button">
    New location
  </Button>
);

describe('F-30 New location stays visible', () => {
  it('does not hide the header primary because of a brand-coloured mark in an empty state', () => {
    render(
      <main>
        <PageHeader title="Locations" primary={newLocation} />
        {/* e.g. a coloured dot or badge in some list's empty state, with no button of its own */}
        <EmptyState list title="No zones yet" description={<span className="bg-primary">A</span>} />
      </main>,
    );
    expect(hidden(screen.getByRole('button', { name: 'New location' }).closest('[data-slot="page-primary"]')!)).toBe(
      false,
    );
  });

  it('never hides a pinned header primary', () => {
    render(
      <main>
        <PageHeader title="Locations" primary={newLocation} pinPrimary />
        <EmptyState list title="No locations yet" action={<Button variant="primary">Add</Button>} />
      </main>,
    );
    const slot = screen.getByRole('button', { name: 'New location' }).closest('[data-slot="page-primary"]')!;
    expect(slot.hasAttribute('data-pinned')).toBe(true);
    expect(hidden(slot)).toBe(false);
  });

  it('still hides an unpinned header primary while the empty state shows the same button', () => {
    render(
      <main>
        <PageHeader title="Return orders" primary={<Button variant="primary">New RMA</Button>} />
        <EmptyState list title="No return orders yet" action={<Button variant="primary">New RMA</Button>} />
      </main>,
    );
    const [header] = screen.getAllByRole('button', { name: 'New RMA' });
    expect(hidden(header.closest('[data-slot="page-primary"]')!)).toBe(true);
  });

  it('leaves New location in the header unless the list is settled and has no rows', () => {
    expect(emptyStateCarriesNewLocation({ bare: false, rows: [{ id: 'a' }], isLoading: false })).toBe(false);
    // A row on screen keeps the header button even if the total says 0.
    expect(emptyStateCarriesNewLocation({ bare: true, rows: [{ id: 'a' }], isLoading: false })).toBe(false);
    expect(emptyStateCarriesNewLocation({ bare: true, rows: [], isLoading: true })).toBe(false);
    expect(emptyStateCarriesNewLocation({ bare: false, rows: [], isLoading: false })).toBe(false);
    expect(emptyStateCarriesNewLocation({ bare: true, rows: [], isLoading: false })).toBe(true);
  });
});
