import { expect, it, vi } from 'vitest';
import type { OrgSummary } from '../orgs';
const { source } = vi.hoisted(() => ({ source: vi.fn() }));
vi.mock('./app-urls', () => ({ appUrls: () => ({}) }));
vi.mock('../billing/context', () => ({ getBillingContext: async () => null }));
vi.mock('../portal-permissions', () => ({ portalAllows: async () => false }));
vi.mock('./db', () => ({ getSearchDb: () => ({}), timeLimited: () => source }));
vi.mock('./run', () => ({ SEARCH_SOURCES: { crm: source } }));
import { visiblePicks } from './remembered';
it('uses live fields and hides a cached title immediately after revocation or lookup failure', async () => {
  const org = { id: 'org', slug: 'demo', roleString: 'member' } as OrgSummary;
  const result = {
    app: 'crm',
    id: 'board',
    kind: 'board',
    href: 'https://crm.test/demo/board',
    title: 'Cached title',
    subtitle: null,
  } as const;
  const stat = { href: result.href, kind: result.kind, pickCount: 1, lastPickedAt: new Date() };
  const read = () => visiblePicks(org, 'user', [{ result, stat }]);
  source
    .mockResolvedValueOnce([{ ...result, title: 'Current title' }])
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error('query unavailable'));
  expect(await read()).toEqual([{ result: { ...result, title: 'Current title' }, stat }]);
  expect(await read()).toEqual([]);
  expect(await read()).toEqual([]);
  expect(
    await visiblePicks({ ...org, roleString: 'deactivated:member' }, 'user', [{ result, stat }]),
  ).toEqual([]);
  expect(source).toHaveBeenCalledTimes(3);
  expect(source).toHaveBeenCalledWith(
    expect.objectContaining({ remembered: { key: 'board', parent: 'demo' } }),
  );
});
