// @vitest-environment jsdom
/**
 * One set of tabs for every app (UX-02, decided by the owner on 2026-12-23). A tab with nothing in
 * it shows no "0", in the CRM and Projects too.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './primitives/tabs';

let host: HTMLElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root.render(
      <Tabs defaultValue="all">
        <TabsList aria-label="Tasks">
          <TabsTrigger value="all" count={7}>
            All
          </TabsTrigger>
          <TabsTrigger value="late" count={0}>
            Late
          </TabsTrigger>
          <TabsTrigger value="mine">Mine</TabsTrigger>
          <TabsTrigger value="done" count={120}>
            Done
          </TabsTrigger>
        </TabsList>
        <TabsContent value="all">All tasks</TabsContent>
        <TabsContent value="late">Late tasks</TabsContent>
        <TabsContent value="mine">My tasks</TabsContent>
      </Tabs>,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const tabs = () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')];

it('shows a count, leaves out a count of 0 and stops counting at 99', () => {
  expect(tabs().map((tab) => tab.textContent)).toEqual(['All7', 'Late', 'Mine', 'Done99+']);
});

it('moves with the arrow keys and shows the panel of the tab', async () => {
  await act(async () => tabs()[0].focus());
  await act(async () => {
    tabs()[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
  expect(host.querySelector('[role="tabpanel"]:not([hidden])')!.textContent).toBe('Late tasks');
});

it('comes from the one shared file in all five apps', () => {
  for (const app of ['crm', 'projects', 'pulse', 'crew', 'ledger']) {
    const file = path.join(import.meta.dirname, '../../../apps', app, 'src/components/ui/tabs.tsx');
    const source = readFileSync(file, 'utf8');
    expect(source, app).toContain("from '@kitstak/ui/primitives/tabs'");
    expect(source, app).not.toContain('forwardRef');
  }
});
