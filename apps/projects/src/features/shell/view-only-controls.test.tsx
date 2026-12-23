// @vitest-environment jsdom
/**
 * View only in Projects (UX-05, docs/billing/SPEC.md 9.4): the shell holds back every control whose
 * label starts a change, and a person's own name stays in reach.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewOnlyGuard, WRITE_COMMAND } from '@kitstak/ui/view-only';

const updateUser = vi.hoisted(() => vi.fn(async () => ({ data: {}, error: null })));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/auth-client', () => ({ authClient: { updateUser, changePassword: vi.fn() } }));
vi.mock('@/server/actions/prefs', () => ({ updatePrefsAction: vi.fn() }));
vi.mock('./shell-context', () => ({
  useShell: () => ({
    user: { id: 'u1', name: 'Pat', email: 'pat@acme.test', image: null },
    org: { id: 'o1', name: 'Acme' },
    orgRole: 'member',
  }),
}));

const { ProfileSection } = await import('@/features/settings/profile-section');

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (children: ReactNode) =>
  act(async () =>
    root.render(
      <>
        {children}
        <ViewOnlyGuard active notice={null} pathname="/" writeLabel={WRITE_COMMAND} homeHref="/" />
      </>,
    ),
  );
const press = (label: string) =>
  act(async () =>
    [...document.querySelectorAll('button')].find((control) => control.textContent === label)!.click(),
  );
const held = () => document.querySelector<HTMLDialogElement>('[data-testid="view-only-dialog"]')!.open;

describe('Projects in view only', () => {
  it('turns the label rule on in the shell', () => {
    const shell = readFileSync(path.join(import.meta.dirname, 'app-shell.tsx'), 'utf8');
    expect(shell).toMatch(/<ViewOnlyGuard[^>]*writeLabel=\{WRITE_COMMAND\}/);
  });

  it('holds back a control that changes data', async () => {
    const add = vi.fn();
    await render(
      <button type="button" onClick={add}>
        Add task
      </button>,
    );
    await press('Add task');
    expect(add).not.toHaveBeenCalled();
    expect(held()).toBe(true);
  });

  it('opens a task whose name starts with a write word', async () => {
    const open = vi.fn();
    await render(
      <button type="button" onClick={open}>
        Approve the budget for samples
      </button>,
    );
    await press('Approve the budget for samples');
    expect(open).toHaveBeenCalledOnce();
    expect(held()).toBe(false);
  });

  it('still lets a person save their own name', async () => {
    await render(<ProfileSection notificationPrefs={{}} />);
    const input = document.querySelector<HTMLInputElement>('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Pat Lee');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('Save name');
    expect(updateUser).toHaveBeenCalledWith({ name: 'Pat Lee' });
    expect(held()).toBe(false);
  });
});
