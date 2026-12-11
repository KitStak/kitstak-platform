/**
 * F-120: the two locks that close organization delete. The end to end proof (an owner's request
 * refused through a real auth instance, every row kept) is in
 * packages/billing/src/server/org-delete-closed.test.ts, which needs the database.
 */
import { describe, expect, it } from 'vitest';
import {
  ORG_DELETE_CLOSED_CODE,
  ORG_DELETE_CLOSED_MESSAGE,
  ORG_DELETE_PATH,
  orgDeleteGuardPlugin,
} from './org-delete-guard';
import { organizationPlugin, sharedAuthOptions } from './options';

describe('organization delete is closed', () => {
  it('the shared organization plugin refuses delete by itself, with or without app extras', () => {
    expect(organizationPlugin().options?.disableOrganizationDeletion).toBe(true);
    expect(organizationPlugin({ organizationHooks: {} }).options?.disableOrganizationDeletion).toBe(true);
    const [shared] = sharedAuthOptions.plugins;
    expect(shared.options?.disableOrganizationDeletion).toBe(true);
  });

  it('the guard plugin matches the delete endpoint and nothing else', () => {
    const [hook] = orgDeleteGuardPlugin().hooks?.before ?? [];
    expect(hook).toBeDefined();
    const matches = (path: string) => hook!.matcher({ path } as Parameters<typeof hook.matcher>[0]);
    expect(matches(ORG_DELETE_PATH)).toBe(true);
    expect(matches('/organization/update')).toBe(false);
    expect(matches('/organization/leave')).toBe(false);
  });

  it('the message is plain and has no dashes', () => {
    expect(ORG_DELETE_CLOSED_CODE).toBe('ORGANIZATION_DELETE_CLOSED');
    expect(ORG_DELETE_CLOSED_MESSAGE).toBe(
      'To close this organization, contact KitStak support. Your data is kept until then.',
    );
    expect(ORG_DELETE_CLOSED_MESSAGE).not.toMatch(/[–—]|--/);
  });
});
