// @vitest-environment jsdom
/** UX-01: links, reloads and Cancel ask before typed work is dropped. */
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUnsavedChanges } from './primitives/unsaved-changes';

let host: HTMLElement;
let root: Root;
const navigate = vi.fn();

function Page({ dirty }: { readonly dirty: boolean }) {
  const { guard, leave } = useUnsavedChanges(dirty, navigate);
  return (
    <>
      <a href="/jobs/list">Jobs</a>
      <button type="button" onClick={() => leave('/jobs')}>
        Cancel
      </button>
      {guard}
    </>
  );
}
const show = (dirty: boolean) => act(async () => root.render(<Page dirty={dirty} />));
const press = (label: string) =>
  act(async () => {
    const found = [...document.querySelectorAll<HTMLElement>('a, button')].find(
      (entry) => entry.textContent === label,
    );
    if (!found) throw new Error(`No ${label}`);
    found.click();
  });
const asks = () => document.body.textContent?.includes('Leave without saving?');
const reload = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  navigate.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('useUnsavedChanges', () => {
  it('leaves at once when nothing changed', async () => {
    await show(false);
    await press('Cancel');
    expect(navigate).toHaveBeenCalledWith('/jobs');
    expect(asks()).toBe(false);
    expect(reload()).toBe(false);
  });

  it('asks on Cancel: Keep editing stays, Discard changes leaves', async () => {
    await show(true);
    await press('Cancel');
    expect(asks()).toBe(true);
    await press('Keep editing');
    expect(asks()).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    await press('Cancel');
    await press('Discard changes');
    expect(navigate.mock.calls).toEqual([['/jobs']]);
  });

  it('asks on a link and on a reload', async () => {
    await show(true);
    await press('Jobs');
    expect(asks()).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    await press('Discard changes');
    expect(navigate).toHaveBeenCalledWith('/jobs/list');
    expect(reload()).toBe(true);
  });
});

it.each([
  'pulse/src/features/jobs/new-job-wizard.tsx',
  'projects/src/features/projects/new-project-wizard.tsx',
  'crm/src/features/admin/sections/general-section.tsx',
  'projects/src/features/programs/imports/import-dialog.tsx',
  'ledger/src/features/sync/mapping-wizard.tsx',
])('%s asks before it drops typed work', (file) => {
  const source = readFileSync(`../../apps/${file}`, 'utf8');
  expect(source).toMatch(/useUnsavedChanges\(/);
  expect(source).toContain('{guard}');
});
