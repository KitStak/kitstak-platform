import { describe, expect, test } from 'vitest';
import type { Module } from '@kitstak/entitlements';
import { isKnownHref } from './picks';

const URLS: Record<Module, string> = {
  crm: 'https://crm.test',
  wms: 'https://wms.test',
  projects: 'https://projects.test',
  pulse: 'https://pulse.test',
  crew: 'https://crew.test',
  ledger: 'https://ledger.test',
};

describe('isKnownHref', () => {
  test.each(['/billing', 'https://pulse.test/jobs/1', 'https://crm.test', 'https://crm.test?x=1'])(
    'accepts %s',
    (href) => {
      expect(isKnownHref(href, URLS)).toBe(true);
    },
  );

  test.each([
    '//evil.test/x',
    'https://evil.test/jobs/1',
    'https://pulse.test.evil.test/x',
    'https://pulse.testing/x',
    'javascript:alert(1)',
  ])('refuses %s', (href) => {
    expect(isKnownHref(href, URLS)).toBe(false);
  });
});
