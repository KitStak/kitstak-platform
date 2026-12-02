/** Which preview apps an organization opened, and the token scopes that go with them (0014). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authenticateApiToken, createApiToken, recordApiTokenEvent } from './api-tokens';
import { openedPreviewApps } from './preview-apps';
import { createTestOrg, databaseReady, type TestOrg } from './programs/test-support';

const ready = await databaseReady(['core.api_tokens', 'crew.settings', 'ledger.settings']);

describe.skipIf(!ready)('preview apps (database)', () => {
  let org: TestOrg;

  beforeAll(async () => {
    org = await createTestOrg('preview-apps');
  });
  afterAll(async () => org?.destroy());

  it('lists an app once the organization has its settings row', async () => {
    expect(await openedPreviewApps(org.db, org.orgId)).toEqual([]);
    await org.query('insert into crew.settings (org_id) values ($1)', [org.orgId]);
    expect(await openedPreviewApps(org.db, org.orgId)).toEqual(['crew']);
    await org.query('insert into ledger.settings (org_id, timezone) values ($1, $2)', [org.orgId, 'UTC']);
    expect(await openedPreviewApps(org.db, org.orgId)).toEqual(['crew', 'ledger']);
    expect(await openedPreviewApps(org.db, 'not an id')).toEqual([]);
  });

  it.each(['crew', 'ledger'] as const)('stores a token and an event for %s', async (app) => {
    const made = await createApiToken(org.db, { orgId: org.orgId, userId: org.userId, name: app, scopes: [`${app}:write`], days: 7 });
    const who = await authenticateApiToken(org.db, `Bearer ${made.token}`, { app, level: 'write' });
    expect(who.scopes).toEqual([`${app}:read`, `${app}:write`]);
    await expect(authenticateApiToken(org.db, `Bearer ${made.token}`, { app: 'pulse', level: 'read' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await recordApiTokenEvent(org.db, { tokenId: made.record.id, orgId: org.orgId, app, action: 'x', ok: true, dryRun: true, errorCode: null, target: {} });
  });

  it('holds every scope at once, and nothing the database does not know', async () => {
    const all = ['crm', 'projects', 'pulse', 'crew', 'ledger'].map((app) => `${app}:write`);
    const made = await createApiToken(org.db, { orgId: org.orgId, userId: org.userId, name: 'all', scopes: all, days: 7 });
    expect(made.record.scopes).toHaveLength(10);
    await expect(org.query('update core.api_tokens set scopes = array[\'wms:write\'] where id = $1', [made.record.id])).rejects.toThrow(/api_tokens_scopes_v2_check/);
  });
});
