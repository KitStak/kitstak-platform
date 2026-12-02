/** The Ledger switcher origin is read through the bridge and fails soft (docs/ledger/SPEC.md 9.7). */
import { describe, expect, it, vi } from 'vitest';
import type { BridgeExecutor } from '@kitstak/ledger-bridge';

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/env', () => ({ ledgerUrl: () => 'http://ledger.test' }));

const { ledgerSwitcherUrl } = await import('./ledger-switcher');
const ORG = '11111111-2222-4333-8444-555555555555';
const executor = (installed: boolean | 'error'): BridgeExecutor => ({
  execute: async () => {
    if (installed === 'error') throw new Error('down');
    return { rows: [{ installed }] };
  },
  transaction: async (fn) => fn(executor(installed)),
});

describe('Ledger row in the Projects app switcher', () => {
  it('gives Ledger its origin when the gate lets the org in and Ledger is set up', async () => {
    expect(await ledgerSwitcherUrl(ORG, executor(true), () => 'full')).toBe('http://ledger.test');
  });
  it('hides the row when the gate is shut, Ledger is not installed, or the read fails', async () => {
    expect(await ledgerSwitcherUrl(ORG, executor(true), () => 'locked')).toBeNull();
    expect(await ledgerSwitcherUrl(ORG, executor(false), () => 'full')).toBeNull();
    expect(await ledgerSwitcherUrl(ORG, executor('error'), () => 'full')).toBeNull();
  });
});
