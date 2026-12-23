import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { canSee, navEntryFor, navFor } from '@/lib/nav';
import { LEDGER_ROLES, rightsFor, type LedgerRight, type LedgerRole } from '@/lib/permissions';
import { PALETTE_ACTIONS, paletteActionsFor } from './palette-actions';

const as = (role: LedgerRole, canApproveBills = false) =>
  paletteActionsFor(rightsFor(role, canApproveBills)).map((action) => action.id);

describe('the command palette actions by right (UX-04)', () => {
  it('offers an owner every action', () => {
    expect(as('owner')).toEqual(PALETTE_ACTIONS.map((action) => action.id));
  });

  it('offers nobody an action their role holds no right for', () => {
    for (const role of LEDGER_ROLES) {
      const rights = rightsFor(role);
      for (const action of paletteActionsFor(rights))
        expect(
          action.needs.some((right) => rights.includes(right)),
          `${role} ${action.id}`,
        ).toBe(true);
      for (const action of PALETTE_ACTIONS)
        if (!action.needs.some((right) => rights.includes(right)))
          expect(as(role), `${role} ${action.id}`).not.toContain(action.id);
    }
  });

  it('offers a viewer no action: a viewer changes nothing', () => {
    expect(as('viewer')).toEqual([]);
  });

  it('offers an approver the two queues and their own expense, and nothing of invoices or the bank', () => {
    expect(as('approver')).toEqual(['approve-bills', 'new-expense', 'approve-expenses']);
  });

  it('offers a submitter New expense only', () => {
    expect(as('submitter')).toEqual(['new-expense']);
  });

  it('offers a person with no access nothing', () => {
    expect(as('none')).toEqual([]);
    expect(paletteActionsFor([])).toEqual([]);
  });

  it('keeps closing a month and QuickBooks sync from a bookkeeper, and adds the bill queue with the switch', () => {
    const bookkeeper = as('bookkeeper');
    for (const id of ['close-month', 'accounting-tool', 'approve-bills'] as const)
      expect(bookkeeper).not.toContain(id);
    expect(as('bookkeeper', true)).toContain('approve-bills');
  });

  it('follows rights, not the role name', () => {
    const rights: LedgerRight[] = ['money:read', 'bank:reconcile'];
    expect(paletteActionsFor(rights).map((action) => action.id)).toEqual(['import-statement']);
  });

  it('sends every offered action to a page the same person finds in the navigation', () => {
    for (const role of LEDGER_ROLES) {
      const rights = rightsFor(role);
      for (const action of paletteActionsFor(rights)) {
        const entry = navEntryFor(action.href);
        expect(entry, `${role} ${action.id}`).toBeDefined();
        expect(canSee(entry!, rights), `${role} ${action.id}`).toBe(true);
        expect(navFor(rights).map((item) => item.id)).toContain(entry!.id);
      }
    }
  });

  it('gives every action a label, a place to go and its own id', () => {
    expect(new Set(PALETTE_ACTIONS.map((action) => action.id)).size).toBe(PALETTE_ACTIONS.length);
    for (const action of PALETTE_ACTIONS) {
      expect(action.label.length).toBeGreaterThan(0);
      expect(action.href.startsWith('/')).toBe(true);
      expect(action.needs.length).toBeGreaterThan(0);
    }
  });

  it('is what the palette draws, with its pages from the navigation list', () => {
    const source = readFileSync(fileURLToPath(new URL('./command-palette.tsx', import.meta.url)), 'utf8');
    expect(source).toContain('const pages = navFor(rights);');
    expect(source).toContain('const actions = paletteActionsFor(rights);');
    expect(source).not.toMatch(/\bPALETTE_ACTIONS\b/);
    expect(source).not.toMatch(/\bNAV\b/);
  });
});
