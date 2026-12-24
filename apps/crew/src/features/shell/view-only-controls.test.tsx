// @vitest-environment jsdom
/**
 * View only in Crew (F-211, docs/billing/SPEC.md 9.4): the shell holds back every control whose label
 * starts a change, and a person, an agency or a site whose name starts with a write word still opens.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewOnlyGuard, WRITE_COMMAND_OPERATIONS, WRITE_LABEL } from '@kitstak/ui/view-only';

const pressed = vi.fn();
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  pressed.mockReset();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** Presses one control under the guard, set as the shell sets it. True when the dialog opened instead. */
async function held(label: string, icon = false): Promise<boolean> {
  await act(async () =>
    root.render(
      <>
        <button type="button" aria-label={icon ? label : undefined} onClick={pressed}>
          {icon ? <svg /> : label}
        </button>
        <ViewOnlyGuard
          active
          notice={null}
          pathname="/"
          writeLabel={WRITE_COMMAND_OPERATIONS}
          writeIconLabel={WRITE_LABEL}
        />
      </>,
    ),
  );
  await act(async () => host.querySelector('button')!.click());
  return host.querySelector<HTMLDialogElement>('[data-testid="view-only-dialog"]')!.open;
}

describe('Crew in view only', () => {
  it('turns the label rule on in the shell', () => {
    const shell = readFileSync(path.join(import.meta.dirname, 'app-shell.tsx'), 'utf8');
    expect(shell).toMatch(
      /<ViewOnlyGuard[^>]*writeLabel=\{WRITE_COMMAND_OPERATIONS\}\s+writeIconLabel=\{WRITE_LABEL\}/,
    );
  });

  it.each([
    'Add person',
    'Add a break check',
    'Save labor rules',
    'Add open spots',
    'Approve and lock the week',
    'Add from templates',
  ])('holds back "%s"', async (label) => {
    expect(await held(label)).toBe(true);
    expect(pressed).not.toHaveBeenCalled();
  });

  it('opens a record whose name starts with a write word, and holds back its edit icon', async () => {
    expect(await held('New Horizons Staffing')).toBe(false);
    expect(pressed).toHaveBeenCalledOnce();
    expect(await held('Edit New Horizons Staffing', true)).toBe(true);
    expect(pressed).toHaveBeenCalledOnce();
  });
});
