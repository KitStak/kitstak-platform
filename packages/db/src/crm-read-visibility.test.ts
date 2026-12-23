/**
 * The inputs of the CRM board rule for sibling servers (AZ-03, F-137). The SQL itself is proven
 * against the database by Portal's search tests and Projects' `crm-visibility.db.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { crmBoardViewer, crmVisibleBoards } from './crm-read';

const ORG = '00000000-0000-4000-8000-000000000001';
const USER = '00000000-0000-4000-8000-000000000002';
const all = () => true;
const grant = (role: string, scopes?: Record<string, unknown>, permissions: unknown[] = ['x']) => ({
  role,
  permissions,
  ...(scopes ? { scopes } : {}),
});
const viewer = (over: Partial<Parameters<typeof crmBoardViewer>[0]>) =>
  crmBoardViewer({
    orgId: ORG,
    userId: USER,
    membership: 'member',
    coreRoles: false,
    assignments: [],
    can: all,
    ...over,
  });
const text = (value: ReturnType<typeof crmVisibleBoards>) => new PgDialect().sqlToQuery(value).sql;

describe('crmBoardViewer', () => {
  it('uses the organization role while the CRM does not use Core roles', () => {
    expect(viewer({ membership: 'admin' })).toMatchObject({ role: 'admin', readAll: true });
    expect(viewer({ membership: 'guest', assignments: [grant('crm.owner')] }).role).toBe('guest');
  });

  it('takes the highest whole app CRM template with Core roles', () => {
    const got = viewer({
      membership: 'guest',
      coreRoles: true,
      assignments: [grant('crm.viewer'), grant('crm.admin'), grant('crm.member')],
    });
    expect(got).toMatchObject({ role: 'admin', readAll: true });
  });

  it('reads a custom only, scoped or empty grant as a guest', () => {
    for (const assignments of [
      [grant('custom.sales')],
      [grant('crm.admin', { board: ['b1'] })],
      [grant('crm.owner', undefined, [])],
      [],
    ])
      expect(viewer({ membership: 'owner', coreRoles: true, assignments })).toMatchObject({
        role: 'guest',
        readAll: false,
      });
  });

  it('needs the read all permission as well as the role', () => {
    const can = (permission: string) => permission !== 'crm.boards.read_all';
    expect(viewer({ membership: 'owner', can })).toMatchObject({ readAll: false, boards: true, items: true });
    expect(viewer({ membership: 'member' }).readAll).toBe(false);
    expect(viewer({ can: () => false })).toMatchObject({ boards: false, items: false, readAll: false });
  });
});

describe('crmVisibleBoards', () => {
  it('asks for nothing more than the organization for read all', () => {
    const sql = text(crmVisibleBoards(viewer({ membership: 'owner' })));
    expect(sql).not.toContain('board_members');
    expect(sql).toContain('b.deleted_at is null');
  });

  it('holds a guest to boards they are a member of', () => {
    const sql = text(crmVisibleBoards(viewer({ membership: 'guest' })));
    expect(sql).toContain('crm.board_members');
    expect(sql).not.toContain("b.privacy = 'main'");
  });

  it('adds main boards of a visible workspace for everyone else', () => {
    const sql = text(crmVisibleBoards(viewer({ membership: 'member' })));
    expect(sql).toContain('crm.board_members');
    expect(sql).toContain("b.privacy = 'main'");
    expect(sql).toContain("w.kind = 'open'");
    expect(sql).toContain('crm.workspace_members');
  });
});
