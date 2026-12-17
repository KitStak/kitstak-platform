import { expect, it } from 'vitest';
import { siblingHandoffOrigin } from './vercel-preview';
const live = 'https://wms.kitstak.app';
const VERCEL_BRANCH_URL = 'projects-git-qa-kitstak-workflows-kitstakllc.vercel.app';
it('keeps build handoffs on the Projects Preview branch', () => {
  expect(siblingHandoffOrigin('projects', 'wms', live, { VERCEL_ENV: 'preview', VERCEL_BRANCH_URL })).toBe(
    'https://wms-git-qa-kitstak-workflows-kitstakllc.vercel.app',
  );
  expect(siblingHandoffOrigin('projects', 'wms', live, { VERCEL_ENV: 'production', VERCEL_BRANCH_URL })).toBe(
    live,
  );
});
it.each([
  '',
  VERCEL_BRANCH_URL + '.example',
  VERCEL_BRANCH_URL.replace('projects', 'crm'),
  VERCEL_BRANCH_URL.replace('kitstakllc', 'other'),
])('fails closed for %s', (host) => {
  expect(
    siblingHandoffOrigin('projects', 'wms', live, { VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: host }),
  ).toBe('https://preview-unavailable.invalid');
});

it.each(['crew', 'ledger', 'pulse', 'wms'] as const)(
  'keeps %s invitation links on the matching Portal preview',
  (app) => {
    const source = { VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: VERCEL_BRANCH_URL.replace('projects', app) };
    expect(siblingHandoffOrigin(app, 'portal', 'https://kitstak.app', source)).toBe(
      'https://portal-git-qa-kitstak-workflows-kitstakllc.vercel.app',
    );
    expect(siblingHandoffOrigin(app, 'portal', 'https://kitstak.app', { ...source, VERCEL_BRANCH_URL })).toBe(
      'https://preview-unavailable.invalid',
    );
  },
);
