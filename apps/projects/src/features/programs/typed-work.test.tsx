// @vitest-environment jsdom
/** UX-01: a new program and a program import ask before typed work is dropped, on every way out. */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/x',
  useSearchParams: () => new URLSearchParams(),
}));

const actions = vi.hoisted(() => ({ save: vi.fn(), create: vi.fn() }));
vi.mock('@/server/actions/programs', () => ({
  createProgramAction: actions.create,
  deleteProgramDraftAction: vi.fn(),
  saveProgramDraftAction: actions.save,
}));
vi.mock('@/server/actions/imports', () => ({
  commitOutputImportAction: vi.fn(),
  commitPlanImportAction: vi.fn(),
  previewOutputImportAction: vi.fn(),
  previewPlanImportAction: vi.fn(),
}));
vi.mock('@/server/actions/builds', () => ({ undoCreateBuildsAction: vi.fn() }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<object>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/lib/hooks/use-programs', () => ({
  useProgram: () => ({ data: undefined }),
  programInvalidations: () => [],
}));
vi.mock('@/features/shell/shell-context', () => ({
  useShell: () => ({ can: () => true, user: { id: 'u1' }, appUrls: {} }),
}));
// The first step stands in for all of them: they share one `set`.
vi.mock('./wizard/step-basics', () => ({
  takenMessages: () => ({}),
  StepBasics: ({ state, set }: { state: { basics: Record<string, string> }; set: (u: unknown) => void }) => (
    <>
      {['name', 'notes'].map((field) => (
        <input
          key={field}
          aria-label={field}
          value={state.basics[field] ?? ''}
          onChange={(event) =>
            set((old: { basics: object }) => ({
              ...old,
              basics: { ...old.basics, [field]: event.target.value },
            }))
          }
        />
      ))}
    </>
  ),
}));
vi.mock('./wizard/quick-setup', () => ({
  QuickSetup: ({
    state,
    set,
    onCreate,
  }: {
    state: unknown;
    set: (update: unknown) => void;
    onCreate: (state: unknown) => void;
  }) => (
    <>
      <button
        onClick={() =>
          set((old: { basics: object }) => ({
            ...old,
            basics: { ...old.basics, name: 'Gloves', key: 'GLOVE' },
          }))
        }
      >
        Type a name
      </button>
      <button onClick={() => onCreate(state)}>Create</button>
    </>
  ),
}));
vi.mock('./wizard/wizard-model', async (original) => ({
  ...(await original<object>()),
  stepProblems: () => ({}),
  toPayload: () => ({}),
}));
vi.mock('./wizard/preview-rail', () => ({ PreviewRail: () => null, ProjectedMonth: () => null }));

import { ImportDialog } from './imports/import-dialog';
import { NewProgramWizard } from './wizard/new-program-wizard';

let host: HTMLElement;
let root: Root;

const show = (node: ReactNode) => act(async () => root.render(<TooltipProvider>{node}</TooltipProvider>));
const buttons = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button')].filter(
    (entry) => (entry.getAttribute('aria-label') ?? entry.textContent)?.trim() === name,
  );
/** The last one: the question opens over the form. */
const press = (name: string) =>
  act(async () => {
    const found = buttons(name).at(-1);
    if (!found) throw new Error(`No ${name} button`);
    found.click();
  });
const type = (field: Element | null, value: string) =>
  act(async () => {
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement))
      throw new Error('No such field');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const escape = () =>
  act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
const asks = () => document.body.textContent?.includes('Leave without saving?') ?? false;
const reloadAsks = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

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
  Element.prototype.scrollIntoView = () => {};
  window.scrollTo = () => {};
  push.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('Program import', () => {
  const onClose = vi.fn();
  beforeEach(() => onClose.mockClear());
  const open = () => show(<ImportDialog programKey="GLOVE" kind="output" onClose={onClose} />);
  const rows = () => document.querySelector('[data-testid=import-text]');

  it('closes at once when nothing was pasted', async () => {
    await open();
    await press('Cancel');
    expect(onClose).toHaveBeenCalledOnce();
    expect(asks()).toBe(false);
  });

  it('asks on Cancel, Escape and a reload once rows were pasted, and keeps them', async () => {
    await open();
    await type(rows(), '2026-11-24, GLOVE-S-BR, 100, 2');
    expect(reloadAsks()).toBe(true);
    for (const leave of [() => press('Cancel'), escape]) {
      await leave();
      expect(asks()).toBe(true);
      await press('Keep editing');
      expect(asks()).toBe(false);
    }
    expect(onClose).not.toHaveBeenCalled();
    expect((rows() as HTMLTextAreaElement).value).toContain('GLOVE-S-BR');
    await press('Cancel');
    await press('Discard changes');
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('New program', () => {
  const data = {
    today: '2026-12-01',
    calendar: { timezone: 'UTC', workingDays: [1, 2, 3, 4, 5], holidays: [] },
    drafts: [],
    draft: null,
    prefill: null,
    prefillExtra: null,
    templates: [],
    programs: [],
    taken: [],
    customers: [],
    wonDeals: [],
    kitItems: [],
    pulseJobs: null,
    url: { mode: 'scratch' },
    suggestedKey: null,
    crmOn: false,
    pulseOn: false,
  };
  const open = () =>
    show(
      <>
        <a href="/projects">Projects</a>
        <NewProgramWizard data={data as never} />
      </>,
    );
  const field = (name: string) => document.querySelector(`input[aria-label=${name}]`);
  const saved = { ok: true, data: { id: 'd1', version: 1, savedAt: '2026-12-01T10:00:00Z' } };
  const click = () => act(async () => document.querySelector<HTMLElement>('a[href="/projects"]')!.click());
  beforeEach(() => actions.save.mockReset().mockResolvedValue(saved));

  it('closes at once when nothing was typed', async () => {
    await open();
    await press('Close');
    expect(push).toHaveBeenCalledWith('/programs');
  });

  it('asks before a name was given too, on Close, a link and a reload', async () => {
    await open();
    await type(field('notes'), 'Two shifts');
    expect(reloadAsks()).toBe(true);
    for (const leave of [() => press('Close'), click]) {
      await leave();
      expect(asks()).toBe(true);
      // Nothing to keep it under yet, so the only Save draft is the one on the page.
      expect(buttons('Save draft')).toHaveLength(1);
      await press('Keep editing');
    }
    expect(push).not.toHaveBeenCalled();
    await click();
    await press('Discard');
    expect(push.mock.calls).toEqual([['/projects']]);
  });

  it('still asks while the program is being made: a create that fails must not cost the work', async () => {
    actions.create.mockReturnValue(new Promise(() => {}));
    await show(<NewProgramWizard data={{ ...data, url: { mode: 'quick' } } as never} />);
    await press('Type a name');
    await press('Create');
    expect(actions.create).toHaveBeenCalledOnce();
    expect(reloadAsks()).toBe(true);
    await press('Close');
    expect(asks()).toBe(true);
    expect(push).not.toHaveBeenCalled();
  });

  it('Save draft leaves once it is saved', async () => {
    await open();
    await type(field('name'), 'Gloves');
    await click();
    await press('Save draft');
    expect(actions.save).toHaveBeenCalledOnce();
    expect(push.mock.calls).toEqual([['/projects']]);
  });

  it('Save draft stays when the save failed', async () => {
    actions.save.mockResolvedValue({ ok: false, error: { code: 'INTERNAL', message: 'Try again' } });
    await open();
    await type(field('name'), 'Gloves');
    await press('Close');
    await press('Save draft');
    expect(actions.save).toHaveBeenCalledOnce();
    expect(push).not.toHaveBeenCalled();
    expect((field('name') as HTMLInputElement).value).toBe('Gloves');
  });

  it('still asks about what was typed while a save was running', async () => {
    let finish: (result: unknown) => void = () => {};
    actions.save.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await open();
    await type(field('name'), 'Gloves');
    await press('Save draft');
    await type(field('notes'), 'Two shifts');
    await act(async () => finish(saved));
    await press('Close');
    expect(asks()).toBe(true);
  });
});
