import { describe, expect, it } from 'vitest';
import {
  crmRecordChecks,
  crmRecordReads,
  mockCrmRecord,
  validCrmRecordRead,
} from '../scripts/crm-record-reads';

const roles = ['owner', 'admin', 'member1', 'member2', 'member3', 'member4', 'viewer', 'guest'];
const id = '11111111-1111-4111-8111-111111111111';
describe('CRM record parity', () => {
  it('maps each unique path to its intended fixture', () => {
    const routes = Object.values(crmRecordReads);
    expect(new Set(routes.map((r) => r.path)).size).toBe(34);
    for (const [fixture, total] of Object.entries({
      boardId: 6,
      itemId: 7,
      workspaceId: 3,
      missingRecordId: 15,
    })) {
      expect(routes.filter((r) => r.fixture === fixture)).toHaveLength(total);
    }
    for (const r of routes) {
      expect(r.path.match(/:id/g)?.length ?? 0).toBe(r.fixture ? 1 : 0);
      expect(r.path).not.toMatch(/(token|auth|stream|export|webhook|trash|setup-guide|cron|quote)/);
    }
    expect(() => crmRecordChecks('member')).toThrow();
  });

  it.each(roles)('keeps permission denials distinct from scoped and absent rows for %s', (role) => {
    const checks = crmRecordChecks(role);
    expect(new Set(checks.map(([route]) => route)).size).toBe(34);
    const elevated = role === 'owner' || role === 'admin';
    const guest = role === 'guest';
    const forbidden = elevated ? [] : ['crm.admin-usage'];
    if (guest)
      forbidden.push(
        'crm.workspace',
        'crm.workspace-tree',
        'crm.workspace-members',
        'crm.board-automations',
        'crm.board-runs',
        'crm.automation',
        'crm.automation-runs',
        'crm.dashboard',
        'crm.widget-data',
      );
    expect(
      checks
        .filter(([, status]) => status === 403)
        .map(([route]) => route)
        .sort(),
    ).toEqual(forbidden.sort());
    expect(checks.filter(([, status]) => status === 404)).toHaveLength(guest ? 22 : 15);
    for (const [route, status, fixture] of checks) {
      expect(crmRecordReads[route as keyof typeof crmRecordReads].fixture).toBe(fixture);
      if (fixture === 'missingRecordId') expect(status).not.toBe(200);
      const key = fixture ? id : undefined;
      if (status === 200) {
        const dto = mockCrmRecord(route, role, key);
        expect(validCrmRecordRead(route, dto, role, key), route).toBe(true);
      } else {
        expect(() => mockCrmRecord(route, role, key)).toThrow();
        expect(validCrmRecordRead(route, [], role, key)).toBe(false);
      }
      for (const invalid of [null, { error: 'denied' }, [{}]])
        expect(validCrmRecordRead(route, invalid, role, key), route).toBe(false);
    }
  });

  it('rejects out-of-scope parent and child data in otherwise valid responses', () => {
    for (const route of [
      'crm.workspace',
      'crm.workspace-tree',
      'crm.board-full',
      'crm.item',
      'crm.item-subscribers',
    ]) {
      const dto = mockCrmRecord(route, 'owner', id);
      expect(validCrmRecordRead(route, dto, 'owner', 'other')).toBe(false);
      expect(validCrmRecordRead(route, dto, 'guest', id)).toBe(false);
    }
    const activity = { id: 'entry', action: 'created', itemId: id, boardId: 'other' };
    expect(validCrmRecordRead('crm.item-activity', [activity], 'member1', id)).toBe(true);
    expect(validCrmRecordRead('crm.board-activity', [activity], 'member1', id)).toBe(false);
    const board = mockCrmRecord('crm.board-full', 'viewer', id) as { items: { boardId: string }[] };
    expect(
      validCrmRecordRead(
        'crm.board-full',
        { ...board, items: board.items.map((r) => ({ ...r, boardId: 'other' })) },
        'viewer',
        id,
      ),
    ).toBe(false);
  });
});
