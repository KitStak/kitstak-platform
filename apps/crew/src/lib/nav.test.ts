import { describe, expect, it } from 'vitest';
import { chordTargets, landingPath, NAV, navFor, navMatches } from './nav';

const ids = (role: Parameters<typeof navFor>[0]) => navFor(role).map((entry) => entry.id);

describe('Crew navigation (SPEC 6)', () => {
  it('lists Home, Schedule, Time, People, Attendance, Plan, then More: Time off, Skills, Import and export, Settings', () => {
    expect(NAV.filter((entry) => entry.group === 'main').map((entry) => entry.label)).toEqual([
      'Home',
      'Schedule',
      'Time',
      'People',
      'Attendance',
      'Plan',
    ]);
    expect(NAV.filter((entry) => entry.group === 'more').map((entry) => entry.label)).toEqual([
      'Time off',
      'Skills',
      'Import and export',
      'Settings',
    ]);
    expect(NAV.filter((entry) => entry.group === 'primary').map((entry) => entry.label)).toEqual(['Today']);
  });

  it('an owner sees everything', () => {
    expect(ids('owner')).toEqual(NAV.map((entry) => entry.id));
  });

  it('leads see Today, Schedule, Time and Plan, and land on Today', () => {
    expect(ids('lead')).toEqual(['today', 'schedule', 'time', 'plan']);
    expect(landingPath('lead')).toBe('/today');
    expect(landingPath('supervisor')).toBe('/');
  });

  it('a viewer sees the read pages only, and no Time cards', () => {
    expect(ids('viewer')).toEqual(['today', 'home', 'schedule', 'skills']);
    expect(ids('supervisor')).toContain('time');
  });

  it('a supervisor sees no Settings; role none sees nothing', () => {
    expect(ids('supervisor')).not.toContain('settings');
    expect(ids('supervisor')).toContain('people');
    expect(navFor('none')).toEqual([]);
  });

  it('matches paths with a boundary, and / only itself', () => {
    const home = NAV.find((entry) => entry.id === 'home')!;
    const time = NAV.find((entry) => entry.id === 'time')!;
    const timeOff = NAV.find((entry) => entry.id === 'time-off')!;
    expect(navMatches(home, '/')).toBe(true);
    expect(navMatches(home, '/people')).toBe(false);
    expect(navMatches(time, '/time/fixes')).toBe(true);
    expect(navMatches(time, '/time-off')).toBe(false);
    expect(navMatches(timeOff, '/time-off')).toBe(true);
  });

  it('every chord is unique and points at a nav entry', () => {
    const chords = NAV.map((entry) => entry.chord).filter(Boolean);
    expect(new Set(chords).size).toBe(chords.length);
    expect(chordTargets('owner').t).toBe('/time');
    expect(chordTargets('lead').p).toBeUndefined();
  });
});

describe('Crew navigation with grants (UX-04)', () => {
  // The top bar, the mobile menu, the command palette, the shortcuts sheet and the go to keys all
  // call navFor(role, can), so one rule decides what each of them offers.
  const granted =
    (...actions: string[]) =>
    (action: string) =>
      actions.includes(action);

  it('a person with no Crew role and a read grant sees pages, and the go to keys follow', () => {
    expect(navFor('none')).toEqual([]);
    const entries = navFor('none', granted('crew:read'));
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((entry) => entry.needs === 'crew:read')).toBe(true);
    const chords = chordTargets('none', granted('crew:read'));
    expect(Object.values(chords).sort()).toEqual(
      entries
        .filter((entry) => entry.chord)
        .map((entry) => entry.href)
        .sort(),
    );
  });

  it('a grant narrower than the role hides the page and its go to key', () => {
    const settings = NAV.find((entry) => entry.id === 'settings')!;
    expect(navFor('owner').map((entry) => entry.id)).toContain('settings');
    const narrowed = (action: string) => action !== settings.needs;
    expect(navFor('owner', narrowed).map((entry) => entry.id)).not.toContain('settings');
    expect(Object.values(chordTargets('owner', narrowed))).not.toContain(settings.href);
  });

  it('no shell surface asks for the entries by role alone', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    for (const file of [
      '../features/command/command-palette.tsx',
      '../features/shell/use-shell-hotkeys.ts',
      '../features/shell/shortcuts-dialog.tsx',
      '../features/shell/nav-model.ts',
    ]) {
      const source = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
      expect(source, file).not.toMatch(/(navFor|chordTargets)\(crewRole\)/);
      expect(source, file).toMatch(/(navFor|chordTargets)\(crewRole, can\)/);
    }
  });
});
