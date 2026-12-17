import { it, expect } from 'vitest';
import { runRequest } from '@kitstak/db/request-pool';
import { bindPortalOrg, portalOrg } from './tenant';

it('keeps concurrent Portal scopes separate and rejects workspace changes', async () => {
  const read = runRequest(async (org: string) => {
    expect(portalOrg()).toBeUndefined();
    bindPortalOrg(org);
    await Promise.resolve();
    expect(() => bindPortalOrg(org + 'other')).toThrow();
    return portalOrg();
  });
  expect(await Promise.all([read('a'), read('b')])).toEqual(['a', 'b']);
  expect(portalOrg()).toBeUndefined();
});
