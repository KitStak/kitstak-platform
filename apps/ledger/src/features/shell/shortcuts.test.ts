import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NAV, chordTargets, navFor } from '@/lib/nav';
import { LEDGER_ROLES, rightsFor, type LedgerRight, type LedgerRole } from '@/lib/permissions';
import { newInvoiceKeyFor, shortcutGroupsFor } from './shortcuts';

const keys = (role: LedgerRole) => Object.keys(chordTargets(rightsFor(role))).sort();
const sheet = (rights: readonly LedgerRight[], title: string) =>
  shortcutGroupsFor(rights)
    .find((group) => group.title === title)
    ?.items.map((item) => item.label);
const source = (file: string) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');

describe('go to keys by right (UX-04)', () => {
  it('answers exactly the keys of the pages the navigation shows, for every role', () => {
    for (const role of LEDGER_ROLES) {
      const rights = rightsFor(role);
      const pages = navFor(rights);
      expect(chordTargets(rights), role).toEqual(
        Object.fromEntries(pages.map((entry) => [entry.chord!.toLowerCase(), entry.href])),
      );
    }
  });

  it('gives an approver the keys of Bills and Expenses only', () => {
    expect(keys('approver')).toEqual(['b', 'x']);
    expect(chordTargets(rightsFor('approver'))).toEqual({ b: '/bills', x: '/expenses' });
  });

  it('gives a submitter the key of Expenses only, and a person with no access none', () => {
    expect(keys('submitter')).toEqual(['x']);
    expect(keys('none')).toEqual([]);
  });

  it('has no key for a page whose right the person lacks', () => {
    for (const role of LEDGER_ROLES) {
      const rights = rightsFor(role);
      const chords = chordTargets(rights);
      for (const entry of NAV)
        if (!entry.needs.some((right) => rights.includes(right))) {
          expect(chords[entry.chord!.toLowerCase()], `${role} ${entry.id}`).toBeUndefined();
          expect(Object.values(chords), `${role} ${entry.id}`).not.toContain(entry.href);
        }
    }
  });

  it('gives every page a key of its own', () => {
    const chords = NAV.map((entry) => entry.chord?.toLowerCase());
    expect(chords.every(Boolean)).toBe(true);
    expect(new Set(chords).size).toBe(NAV.length);
    expect(chords).not.toContain('g');
    expect(chords).not.toContain('n');
  });
});

describe('the n key and the shortcut sheet by right (UX-04)', () => {
  it('opens a new invoice for the roles that may write one, and for nobody else', () => {
    const allowed = LEDGER_ROLES.filter((role) => newInvoiceKeyFor(rightsFor(role)));
    expect(allowed).toEqual(['owner', 'admin', 'bookkeeper']);
    expect(newInvoiceKeyFor(['money:read'])).toBe(false);
    expect(newInvoiceKeyFor([])).toBe(false);
  });

  it('lists every key for an owner, in the order of the navigation', () => {
    const rights = rightsFor('owner');
    expect(sheet(rights, 'Anywhere')).toEqual([
      'Search and commands',
      'Search',
      'New invoice',
      'Show keyboard shortcuts',
    ]);
    expect(sheet(rights, 'Go to')).toEqual(NAV.map((entry) => entry.label));
    expect(shortcutGroupsFor(rights).find((group) => group.title === 'Go to')?.items[0]).toEqual({
      keys: ['G', 'H'],
      label: 'Home',
    });
  });

  it('lists a viewer every page and no New invoice', () => {
    const rights = rightsFor('viewer');
    expect(sheet(rights, 'Anywhere')).toEqual(['Search and commands', 'Search', 'Show keyboard shortcuts']);
    expect(sheet(rights, 'Go to')).toEqual(NAV.map((entry) => entry.label));
  });

  it('lists an approver and a submitter only the pages they may open', () => {
    expect(sheet(rightsFor('approver'), 'Go to')).toEqual(['Bills', 'Expenses']);
    expect(sheet(rightsFor('approver'), 'Anywhere')).not.toContain('New invoice');
    expect(sheet(rightsFor('submitter'), 'Go to')).toEqual(['Expenses']);
  });

  it('leaves the Go to group out for a person with no access', () => {
    expect(shortcutGroupsFor([]).map((group) => group.title)).toEqual(['Anywhere']);
  });

  it('lists a go to key exactly when the key handler answers it', () => {
    for (const role of LEDGER_ROLES) {
      const rights = rightsFor(role);
      const listed = (shortcutGroupsFor(rights).find((group) => group.title === 'Go to')?.items ?? []).map(
        (item) => item.keys[1]!.toLowerCase(),
      );
      expect(listed.sort(), role).toEqual(keys(role));
    }
  });
});

describe('one rule for the top nav, the phone menu, the palette, the keys and the sheet (UX-04)', () => {
  it('reads the navigation list with the rights of the session on every surface', () => {
    expect(source('./nav-model.ts')).toContain('navFor(rights)');
    expect(source('../command/command-palette.tsx')).toContain('navFor(rights)');
    expect(source('./use-shell-hotkeys.ts')).toContain('chordTargets(rights)');
    expect(source('./use-shell-hotkeys.ts')).toContain('newInvoiceKeyFor(rights)');
    expect(source('./shortcuts-dialog.tsx')).toContain('shortcutGroupsFor(rights)');
    expect(source('./shortcuts.ts')).toContain('navFor(rights)');
  });

  it('hides nothing more in view only than the navigation does: no surface reads the plan', () => {
    for (const file of [
      './nav-model.ts',
      './top-nav.tsx',
      './mobile-nav.tsx',
      './shortcuts.ts',
      './shortcuts-dialog.tsx',
      './use-shell-hotkeys.ts',
      '../command/command-palette.tsx',
      '../command/palette-actions.ts',
      '../../lib/nav.ts',
    ])
      expect(source(file), file).not.toMatch(/read_only|readOnly|\bplan\b/);
  });
});
