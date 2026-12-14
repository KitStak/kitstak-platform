import { expect, it } from 'vitest';
import { handoffOrigin } from './handoff-origin';

const source = {
  NODE_ENV: 'test',
  VERCEL_ENV: 'preview',
  VERCEL_BRANCH_URL: 'crm-git-qa-won-routing-kitstakllc.vercel.app',
} as const;
const live = 'https://wms.kitstak.app';

it.each(['projects', 'pulse', 'wms', 'portal'] as const)('keeps %s on the same Preview branch', (app) => {
  expect(handoffOrigin(app, live, source)).toBe(
    'https://' + app + '-git-qa-won-routing-kitstakllc.vercel.app',
  );
});
it.each([
  '',
  'crm-git-foo-other.vercel.app',
  source.VERCEL_BRANCH_URL + '.example.org',
  'crm-git-' + 'a'.repeat(47) + '-kitstakllc.vercel.app',
])('rejects unavailable or unrelated alias %s', (host) => {
  expect(handoffOrigin('projects', live, { ...source, VERCEL_BRANCH_URL: host })).toBe(
    'https://preview-unavailable.invalid',
  );
});
it('preserves production configuration', () => {
  expect(handoffOrigin('wms', live, { ...source, VERCEL_ENV: 'production' })).toBe(live);
});
