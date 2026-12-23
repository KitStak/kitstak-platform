// @vitest-environment jsdom
/**
 * UX-06: the top bar fits from 1280 px up with the menus in it, and folds them into the drawer below
 * that. Exactly one of the two shows at any width: the drawer button hides at the breakpoint where the
 * menus appear. A name that folds to its icon stays readable for a screen reader.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { OrgSwitcher } from '@/components/layout/org-switcher';

const source = (file: string) =>
  readFileSync(path.join(import.meta.dirname, '../../src/components/layout', file), 'utf8');

it('shows the menus from the width where the drawer button goes away', () => {
  const menus = /className="relative hidden (\w+):block"/.exec(source('mega-menu.tsx'))?.[1];
  const drawer = /focus-visible:ring-focus (\w+):hidden"/.exec(source('mobile-nav.tsx'))?.[1];
  expect(menus).toBe('xl');
  expect(drawer).toBe(menus);
});

it('keeps the organization name for a screen reader where only its icon shows', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => root.render(<OrgSwitcher org={{ id: 'o1', name: 'Acme Fulfillment' }} />));
  const name = [...host.querySelectorAll('span')].find((node) => node.textContent === 'Acme Fulfillment')!;
  expect(host.querySelector('[data-testid="org-name"]')?.getAttribute('title')).toContain('Acme Fulfillment');
  expect(name.innerHTML).toContain('Acme Fulfillment');
  expect(host.innerHTML).toContain('xl:max-[1535px]:sr-only');
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
