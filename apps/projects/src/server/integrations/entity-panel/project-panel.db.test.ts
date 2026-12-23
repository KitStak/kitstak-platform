/**
 * The project panel against the database (UX-09, T-25): the project follows the Projects visibility rule, the
 * linked deal follows the CRM board rule for the person, and Pulse roles come from Pulse.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { templateAssignment } from '@kitstak/db/member-roles';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { holds } from '@kitstak/permissions';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '@/server/domain/_shared';

vi.mock('server-only', () => ({}));

const ready = await databaseReady(['pm.projects', 'crm.board_members', 'pulse.member_roles']);

describe.skipIf(!ready)('project panel reads', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let member: DomainContext;
  let outsider: DomainContext;
  let deal = '';
  let dealBoard = '';
  let reads: typeof import('./project-reads');
  let panel: typeof import('./project');

  const one = async (text: string, values: unknown[]) =>
    (await org.query<{ id: string }>(text + ' returning id', values))[0]!.id;

  beforeAll(async () => {
    reads = await import('./project-reads');
    panel = await import('./project');
    org = await createTestOrg('project-panel');
    other = await createTestOrg('project-panel-other');
    const signedIn = async (target: TestOrg, role: 'owner' | 'member', name: string) => {
      const ctx = await target.member(role, name);
      return { ...ctx, coreAssignments: [templateAssignment('core', 'core.' + role)!] };
    };
    owner = await signedIn(org, 'owner', 'Panel Owner');
    member = await signedIn(org, 'member', 'Panel Member');
    outsider = await signedIn(other, 'owner', 'Other Owner');
    const workspace = await one(
      "insert into crm.workspaces (org_id, name, kind, position) values ($1, 'Sales', 'open', 'a0')",
      [org.orgId],
    );
    dealBoard = await one(
      "insert into crm.boards (org_id, workspace_id, name, kind, privacy, position) values ($1, $2, 'Deals', 'deals', 'private', 'a0')",
      [org.orgId, workspace],
    );
    const group = await one(
      "insert into crm.groups (org_id, board_id, title, position) values ($1, $2, 'All', 'a0')",
      [org.orgId, dealBoard],
    );
    deal = await one(
      "insert into crm.items (org_id, board_id, group_id, name, position, values) values ($1, $2, $3, 'Orion deal', 'a0', $4::jsonb)",
      [org.orgId, dealBoard, group, JSON.stringify({ deal_value: { amount: '1200', currency: 'USD' } })],
    );
    const { createProject } = await import('@/server/domain/projects');
    await createProject(owner, { name: 'Orion launch', key: 'ORN' });
    await org.query('update pm.projects set crm_item_id = $1 where org_id = $2 and key = $3', [
      deal,
      org.orgId,
      'ORN',
    ]);
  });

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    clearEntitlementsCache(org.orgId);
  });

  it('shows the linked deal by the CRM board visibility rule', async () => {
    const mine = await reads.linkedDeal(owner, deal);
    expect(mine?.facts).toEqual([
      expect.objectContaining({ label: 'Deal', value: 'Orion deal' }),
      { label: 'Value', value: expect.stringContaining('1,200') },
    ]);
    // The deal is on a private board the member is not on.
    expect(await reads.linkedDeal(member, deal)).toBeNull();
    await org.query('insert into crm.board_members (org_id, board_id, user_id) values ($1, $2, $3)', [
      org.orgId,
      dealBoard,
      member.userId,
    ]);
    expect((await reads.linkedDeal(member, deal))?.facts[0]).toMatchObject({ value: 'Orion deal' });
    // Another organization never reaches it, whoever asks.
    expect(await reads.linkedDeal(outsider, deal)).toBeNull();
    expect(await reads.linkedDeal(owner, 'not-a-uuid')).toBeNull();
    expect(await reads.linkedDeal(owner, null)).toBeNull();
  });

  it('names an account an account when the project is linked to one', async () => {
    const workspace = (
      await org.query<{ workspace_id: string }>('select workspace_id from crm.boards where id = $1', [
        dealBoard,
      ])
    )[0]!.workspace_id;
    const board = await one(
      "insert into crm.boards (org_id, workspace_id, name, kind, privacy, position) values ($1, $2, 'Accounts', 'accounts', 'main', 'a1')",
      [org.orgId, workspace],
    );
    const group = await one(
      "insert into crm.groups (org_id, board_id, title, position) values ($1, $2, 'All', 'a0')",
      [org.orgId, board],
    );
    const account = await one(
      "insert into crm.items (org_id, board_id, group_id, name, position, values) values ($1, $2, $3, 'Orion Inc', 'a0', '{}'::jsonb)",
      [org.orgId, board, group],
    );
    expect((await reads.linkedDeal(owner, account))?.facts).toEqual([
      expect.objectContaining({ label: 'Account', value: 'Orion Inc' }),
    ]);
  });

  it('reads Pulse roles from Pulse, and none for a person outside the organization', async () => {
    const mine = await reads.pulseRoles(owner);
    expect(holds({ assignments: mine }, 'pulse.money.read')).toBe(true);
    expect(await reads.pulseRoles({ orgId: org.orgId, userId: outsider.userId })).toEqual([]);
  });

  it('counts a custom Pulse role by what it grants, not by its name', async () => {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'pulse');
    const custom = async (name: string, permissions: string[]) => {
      const role = await one("insert into core.roles (org_id, app, label) values ($1, 'pulse', $2)", [
        org.orgId,
        name,
      ]);
      for (const permission of permissions)
        await org.query('insert into core.role_permissions (role_id, permission) values ($1, $2)', [
          role,
          permission,
        ]);
      await org.query("delete from core.member_roles where org_id = $1 and user_id = $2 and app = 'pulse'", [
        org.orgId,
        member.userId,
      ]);
      await org.query(
        "insert into core.member_roles (org_id, user_id, app, role_id) values ($1, $2, 'pulse', $3)",
        [org.orgId, member.userId, role],
      );
    };
    await custom('Reads profit', ['pulse.workspace.read', 'pulse.money.read']);
    expect(holds({ assignments: await reads.pulseRoles(member) }, 'pulse.money.read')).toBe(true);
    await custom('No money', ['pulse.workspace.read']);
    expect(holds({ assignments: await reads.pulseRoles(member) }, 'pulse.money.read')).toBe(false);
  });

  it('opens for a person who can see the project and is not found for anyone else', async () => {
    const full = await panel.projectPanel(owner, 'ORN');
    expect(full.subject).toMatchObject({ kind: 'project', name: 'Orion launch', code: 'ORN' });
    expect(full.sections.map((s) => s.id)).toEqual(
      expect.arrayContaining(['projects.project.overview', 'crm.project.deal']),
    );
    expect(full.sections[0]!.actions.map((a) => a.id)).toEqual(['edit']);
    await expect(panel.projectPanel(outsider, 'ORN')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('leaves the deal out when the plan locks CRM', async () => {
    // No plan rows and no allow all switch: every app is locked.
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    clearEntitlementsCache(org.orgId);
    const locked = await panel.projectPanel(owner, 'ORN');
    expect(locked.sections.map((s) => s.id)).not.toContain('crm.project.deal');
  });
});
