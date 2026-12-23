import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { newBuildLive, newProgramHref, programPageLive } from '@/features/programs/kit/live-pages';
import { canCreateProject, navigation, shortcut, sidebarPages } from '@/features/shell/navigation';
import { ORG_ROLES, canOrg, type OrgRole } from '@/lib/permissions';
import { PROJECT_TABS } from '@/lib/routes';
import {
  programCreateEntries,
  programPicksLive,
  programsForPick,
  programWorkspaceActions,
  projectPaletteTabs,
  type ProgramCreateViewer,
  type ProgramPaletteViewer,
} from './palette-rules';

const source = (file: string) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
/** What the shell computes for a person: the `project:create` right and a plan that takes changes. */
const mayCreate = (role: OrgRole | null, readOnly = false) =>
  canCreateProject(canOrg(role, 'project:create'), readOnly);

const NO_CAPS = { canEdit: false, canLog: false, canPlan: false, canPropose: false, canClose: false };
const ALL_CAPS = { canEdit: true, canLog: true, canPlan: true, canPropose: true, canClose: true };
const viewer = (over: Partial<ProgramPaletteViewer> = {}): ProgramPaletteViewer => ({
  caps: ALL_CAPS,
  moneyHidden: false,
  canCreate: true,
  typing: true,
  lastMonthClosed: false,
  ...over,
});
const PROGRAM = { status: 'active', canLog: true, canPlan: true };
const creates = (over: Partial<ProgramCreateViewer> = {}) =>
  programCreateEntries({ canCreate: true, canAddBuild: true, programs: [PROGRAM], ...over });
const actions = (over: Partial<ProgramPaletteViewer> = {}) => [...programWorkspaceActions(viewer(over))];

describe('the pages of the palette and the G keys (UX-04)', () => {
  it('lists in Go to exactly the pages of the sidebar, and Search from the top bar', () => {
    const pages = navigation();
    const sidebar = sidebarPages(1, pages);
    const inSidebar = [...sidebar.primary, ...sidebar.secondary, sidebar.settings].map((page) => page.value);
    expect(pages.map((page) => page.value).sort()).toEqual([...inSidebar, 'search'].sort());
  });

  it('answers a G key only for a page of that list', () => {
    const pages = navigation();
    const hrefs = pages.map((page) => page.href);
    for (const letter of 'abcdefghijklmnopqrstuvwxyz') {
      const target = shortcut(letter);
      const page = pages.find((entry) => entry.chord === letter.toUpperCase());
      expect(target, letter).toBe(page?.href);
      if (target) expect(hrefs).toContain(target);
    }
    const chords = pages.flatMap((page) => (page.chord ? [page.chord] : []));
    expect(new Set(chords).size).toBe(chords.length);
  });

  it('gives a page that is switched off neither a row nor a key', () => {
    const pages = navigation(false, false);
    expect(pages.map((page) => page.value)).not.toContain('programs');
    expect(pages.map((page) => page.value)).not.toContain('floor-today-page');
    expect(pages.map((page) => page.chord)).not.toContain('R');
    expect(pages.map((page) => page.chord)).not.toContain('F');
  });

  it('reads that one list in the palette, the key handler and the sidebar', () => {
    expect(source('./command-palette.tsx')).toContain('const pages = navigation();');
    expect(source('../shell/use-shell-hotkeys.ts')).toContain('const target = shortcut(key);');
    expect(source('../shell/sidebar.tsx')).toContain('const pages = sidebarPages(programCounts.running);');
  });
});

describe('creating from the palette by role and plan (UX-04)', () => {
  it('lets members, admins and owners start a project or a program, and nobody below', () => {
    expect(ORG_ROLES.filter((role) => mayCreate(role))).toEqual(['owner', 'admin', 'member']);
    expect(mayCreate(null)).toBe(false);
  });

  it('lets nobody start one on a view only plan', () => {
    for (const role of ORG_ROLES) expect(mayCreate(role, true), role).toBe(false);
  });

  it('uses the same rule as the sidebar for New project and New program', () => {
    const rule = "canCreateProject(can('project:create'), plan?.access === 'read_only')";
    expect(source('./command-palette.tsx')).toContain(`const canCreate = ${rule};`);
    expect(source('../shell/sidebar.tsx')).toContain(`const canCreate = ${rule};`);
    const palette = source('./command-palette.tsx');
    expect(palette).toMatch(/\{canCreate \? \(\s*<Item\s+value="new-project"/);
    expect(palette.match(/canCreate=\{canCreate\}/g)?.length).toBe(1);
    expect(palette.match(/\{ canCreate, canAddBuild: places\.build, programs: /g)?.length).toBe(2);
  });

  it('offers New program only to a person who may create, on a plan that takes changes', () => {
    expect(newProgramHref()).not.toBeNull();
    for (const role of ORG_ROLES) {
      const offered = creates({ canCreate: mayCreate(role) }).includes('new-program');
      expect(offered, role).toBe(role === 'owner' || role === 'admin' || role === 'member');
      expect(creates({ canCreate: mayCreate(role, true) }), role).not.toContain('new-program');
    }
  });

  it('offers the program rows that need a program only when there is one', () => {
    expect(creates({ canCreate: false, programs: [] })).toEqual([]);
    expect(creates({ programs: [] })).toEqual(['new-program']);
    expect(creates({ canCreate: false })).toEqual([
      ...(newBuildLive() ? (['new-build'] as const) : []),
      ...(programPicksLive() ? (['log-output', 'plan-builds'] as const) : []),
      ...(programPageLive('floor') ? (['floor-today'] as const) : []),
    ]);
  });

  it('ties New build, Log output and Plan builds to the right to do them (DYN-16)', () => {
    const readsOnly = { ...PROGRAM, canLog: false, canPlan: false };
    const offered = (over: Partial<ProgramCreateViewer>) =>
      creates({ canCreate: false, canAddBuild: false, ...over }).filter((id) => id !== 'floor-today');
    expect(offered({ programs: [readsOnly] })).toEqual([]);
    expect(offered({ programs: [readsOnly], canAddBuild: true })).toEqual(['new-build']);
    expect(offered({ programs: [readsOnly, { ...readsOnly, canLog: true }] })).toEqual(['log-output']);
    expect(offered({ programs: [readsOnly, { ...readsOnly, canPlan: true }] })).toEqual(['plan-builds']);
    expect(offered({ programs: [{ ...PROGRAM, status: 'done' }] })).toEqual([]);
  });

  it('lists in the picker only the running programs the person may do the pick in', () => {
    const logs = { ...PROGRAM, canPlan: false };
    const plans = { ...PROGRAM, status: 'on_hold', canLog: false };
    const ended = { ...PROGRAM, status: 'done' };
    expect(programsForPick('log', [logs, plans, ended])).toEqual([logs]);
    expect(programsForPick('plan', [logs, plans, ended])).toEqual([plans]);
    expect(source('./program-commands.tsx')).toContain('programsForPick(pick, programs)');
  });
});

describe('the commands inside a program by what the person may do there (UX-04)', () => {
  it('offers a person with every right every action', () => {
    expect(actions().sort()).toEqual(
      [
        'settings-tab',
        'log',
        'plan',
        'new-build',
        'add-variants',
        'new-version',
        'statement',
        'close',
        'import',
        'copy',
      ].sort(),
    );
  });

  it('offers a person with no right in the program only the statement they may read', () => {
    expect(actions({ caps: NO_CAPS, canCreate: false })).toEqual(['statement']);
    expect(actions({ caps: NO_CAPS, canCreate: false, moneyHidden: true })).toEqual([]);
    expect(actions({ caps: NO_CAPS, canCreate: false, typing: false })).toEqual([]);
  });

  it('ties each action to its own right', () => {
    const only = (caps: Partial<typeof NO_CAPS>) =>
      actions({ caps: { ...NO_CAPS, ...caps }, canCreate: false, moneyHidden: true }).sort();
    expect(only({ canEdit: true })).toEqual(['add-variants', 'settings-tab']);
    expect(only({ canLog: true })).toEqual(['import', 'log']);
    expect(only({ canPlan: true })).toEqual(['new-build', 'plan']);
    expect(only({ canClose: true })).toEqual(['close']);
    expect(only({ canPropose: true })).toEqual([]);
    expect(actions({ caps: { ...NO_CAPS, canPropose: true }, canCreate: false })).toContain('new-version');
  });

  it('keeps money commands from a person who may not see money', () => {
    const hidden = actions({ moneyHidden: true });
    expect(hidden).not.toContain('new-version');
    expect(hidden).not.toContain('statement');
  });

  it('does not offer to close a month that is closed', () => {
    expect(actions({ lastMonthClosed: true })).not.toContain('close');
  });

  it('offers Copy program only to a person who may start a program', () => {
    expect(actions({ canCreate: true })).toContain('copy');
    expect(actions({ canCreate: false })).not.toContain('copy');
    for (const role of ORG_ROLES) {
      expect(actions({ canCreate: mayCreate(role) }).includes('copy'), role).toBe(mayCreate(role));
      expect(actions({ canCreate: mayCreate(role, true) }), `${role} view only`).not.toContain('copy');
    }
  });

  it('is what the palette draws: no check of its own in the component', () => {
    const component = source('./program-commands.tsx');
    expect(component).toContain('programWorkspaceActions({');
    expect(component).toContain('new Set(programCreateEntries(viewer))');
    expect(component).not.toMatch(/caps\.can[A-Z]/);
  });
});

describe('the tabs of the project you are in (UX-04)', () => {
  it('offers Settings to owners and editors only', () => {
    expect(projectPaletteTabs('owner')).toEqual(PROJECT_TABS);
    expect(projectPaletteTabs('editor')).toEqual(PROJECT_TABS);
    for (const role of ['commenter', 'viewer', null, undefined]) {
      expect(projectPaletteTabs(role), String(role)).not.toContain('settings');
      expect(projectPaletteTabs(role)).toEqual(PROJECT_TABS.filter((tab) => tab !== 'settings'));
    }
    expect(source('./command-palette.tsx')).toContain('projectPaletteTabs(currentProject.role).map(');
  });
});
