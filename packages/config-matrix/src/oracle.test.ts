/**
 * Unit layer (CONFIGURATION_MATRIX.md section 2.3): the oracle over all 729 three-level vectors,
 * checked against table 3.3 written out a second way, so a slip in either shows.
 */
import { describe, expect, it } from 'vitest';
import { MODULES, type Module, type ModuleAccess } from '@kitstak/entitlements';
import { CROSS_APP_CAPABILITIES } from './capabilities';
import { accessVectors, configurationById, type AppState, type StateVector } from './configurations';
import {
  NOT_APPLICABLE,
  appList,
  expectedApi,
  expectedCapability,
  expectedGate,
  expectedLauncher,
  expectedSwitcher,
} from './oracle';

const STATE_OF: Readonly<Record<ModuleAccess, AppState>> = { full: 'F', read_only: 'V', locked: 'L' };

function toStates(vector: Readonly<Record<Module, ModuleAccess>>): StateVector {
  return Object.fromEntries(MODULES.map((module) => [module, STATE_OF[vector[module]]])) as Record<
    Module,
    AppState
  >;
}

const VECTORS = accessVectors().map(toStates);

describe('the oracle on all 729 vectors', () => {
  it('section 3.2: the gate and the API follow the app state alone', () => {
    for (const states of VECTORS) {
      for (const module of MODULES) {
        const state = states[module];
        expect(expectedGate(states, module)).toBe(
          { F: 'full', V: 'read_only', L: 'locked', A: 'locked' }[state],
        );
        expect(expectedApi(states, module, 'read')).toBe(
          state === 'F' || state === 'V' ? '200' : '402 locked',
        );
        expect(expectedApi(states, module, 'write')).toBe(
          state === 'F' ? '200' : state === 'V' ? '402 read_only' : '402 locked',
        );
      }
    }
  });

  it('section 3.3: a card shows at full when every provider is full, read only when one is view only, never when one is locked', () => {
    let checked = 0;
    for (const states of VECTORS) {
      for (const cap of CROSS_APP_CAPABILITIES) {
        const host = states[cap.host];
        const providers = cap.providers.map((provider) => states[provider]);
        const read = expectedCapability(cap.id, states, { use: 'read', answers: 'level' });
        const write = expectedCapability(cap.id, states, { use: 'write', answers: 'level' });
        const fallback = expectedCapability(cap.id, states, { use: 'closes_fallback', answers: 'level' });
        const shown = expectedCapability(cap.id, states, { use: 'read', answers: 'boolean' });
        if (host === 'L') {
          // The host shows its locked screen; the plan gate rows check that.
          expect([read, write, fallback, shown]).toEqual([
            NOT_APPLICABLE,
            NOT_APPLICABLE,
            NOT_APPLICABLE,
            NOT_APPLICABLE,
          ]);
          continue;
        }
        const anyLocked = providers.includes('L');
        const allFull = providers.every((state) => state === 'F');
        expect(read).toBe(anyLocked ? 'off' : allFull ? 'full' : 'read_only');
        expect(shown).toBe(anyLocked ? 'off' : 'on');
        if (host === 'V') {
          // Writes from a view only host are the plan gate's 402, not a card question.
          expect(write).toBe(NOT_APPLICABLE);
          expect(fallback).toBe(NOT_APPLICABLE);
        } else {
          expect(write).toBe(allFull ? 'full' : 'off');
          expect(fallback).toBe(allFull ? 'full' : 'off');
        }
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('section 3.4: the launcher and every switcher list the apps at F or V', () => {
    for (const states of VECTORS) {
      const open = MODULES.filter((module) => states[module] !== 'L');
      expect(expectedLauncher(states)).toBe(appList(open));
      for (const module of MODULES)
        expect(expectedSwitcher(states, module)).toBe(appList(open.filter((other) => other !== module)));
    }
  });
});

describe('the oracle on named configurations', () => {
  it('C-00 opens nothing and C-63 opens everything', () => {
    const portalOnly = configurationById('C-00').states;
    const all = configurationById('C-63').states;
    expect(expectedLauncher(portalOnly)).toBe('none');
    expect(expectedLauncher(all)).toBe('crm,wms,projects,pulse,crew,ledger');
    expect(expectedCapability('crm.pulse.profit', all, { use: 'read', answers: 'level' })).toBe('full');
    expect(
      expectedCapability('crm.pulse.profit', configurationById('C-01').states, {
        use: 'read',
        answers: 'level',
      }),
    ).toBe('off');
  });

  it('P-02 (WMS and Projects view only, Pulse locked) reads a card of a view only provider as read only', () => {
    const states = configurationById('P-02').states;
    expect(expectedCapability('ledger.wms.purchase_orders', states, { use: 'read', answers: 'level' })).toBe(
      'read_only',
    );
    expect(expectedCapability('ledger.wms.bills', states, { use: 'write', answers: 'level' })).toBe('off');
    expect(expectedCapability('ledger.pulse.billing', states, { use: 'read', answers: 'boolean' })).toBe(
      'off',
    );
  });
});
