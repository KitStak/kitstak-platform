/** The preview gate (docs/ledger/SPEC.md 3.1): full or locked, never view only. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertLedgerOpen, LOCKED_SENTENCE, orgLedgerAccess } from './entitlements';
import { isDomainError } from './errors';

const env = (values: Record<string, string>): NodeJS.ProcessEnv => values as unknown as NodeJS.ProcessEnv;

const KITSTAK = '11111111-1111-4111-8111-111111111111';
const LEDGER_ONLY = 'abcdef00-0000-4000-8000-000000000001';
const NORTHWIND = '33333333-3333-4333-8333-333333333333';

describe('orgLedgerAccess', () => {
  it('lets every org in outside production unless the switch says false', () => {
    expect(orgLedgerAccess({ id: NORTHWIND }, env({ NODE_ENV: 'development' }))).toBe('full');
    expect(orgLedgerAccess({ id: NORTHWIND }, env({ NODE_ENV: 'development', ENTITLEMENTS_DEV_ALLOW_ALL: '0' }))).toBe('locked');
  });

  it('with enforcement on, lets in only the listed org ids (trimmed, any case)', () => {
    const enforced = env({ NODE_ENV: 'production', KITSTAK_PREVIEW_ORGS: ` ${KITSTAK} , ${LEDGER_ONLY},, ` });
    expect(orgLedgerAccess({ id: KITSTAK }, enforced)).toBe('full');
    expect(orgLedgerAccess({ id: LEDGER_ONLY.toUpperCase() }, enforced)).toBe('full');
    expect(orgLedgerAccess({ id: NORTHWIND }, enforced)).toBe('locked');
    expect(orgLedgerAccess({ id: null }, enforced)).toBe('locked');
  });

  it('lets every org in when ENTITLEMENTS_DEV_ALLOW_ALL is true, even in production', () => {
    expect(orgLedgerAccess({ id: NORTHWIND }, env({ NODE_ENV: 'production', ENTITLEMENTS_DEV_ALLOW_ALL: 'true' }))).toBe('full');
  });

  it('the agent endpoint (API tokens) asks the gate about the org of the token', () => {
    const source = readFileSync(path.resolve(__dirname, 'agent/endpoint.ts'), 'utf8');
    expect(source).toContain('assertLedgerOpen({ id: orgId })');
  });

  it('answers a locked org with 402 NOT_ENTITLED and the preview sentence', () => {
    const previous = { ...process.env };
    try {
      process.env.ENTITLEMENTS_DEV_ALLOW_ALL = '0';
      process.env.KITSTAK_PREVIEW_ORGS = KITSTAK;
      let caught: unknown;
      try {
        assertLedgerOpen({ id: NORTHWIND });
      } catch (error) {
        caught = error;
      }
      expect(isDomainError(caught) && caught.status).toBe(402);
      expect(isDomainError(caught) && caught.message).toBe(LOCKED_SENTENCE);
      expect(LOCKED_SENTENCE).toBe('Ledger is in early preview. Ask KitStak to add your workspace.');
      expect(() => assertLedgerOpen({ id: KITSTAK })).not.toThrow();
    } finally {
      process.env = previous;
    }
  });
});
