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
    expect(new Set(routes.map((r) => r.path)).size).toBe(42);
    for (const [fixture, total] of Object.entries({
      boardId: 6,
      itemId: 8,
      workspaceId: 3,
      missingRecordId: 18,
    })) {
      expect(routes.filter((r) => r.fixture === fixture)).toHaveLength(total);
    }
    for (const r of routes) {
      expect(r.path.match(/:id/g)?.length ?? 0).toBe(
        r === crmRecordReads['crm.column-labels'] ? 2 : r.fixture ? 1 : 0,
      );
      expect(r.path).not.toMatch(/(token|auth|stream|export|webhook|trash|setup-guide|cron|quote)/);
    }
    expect(() => crmRecordChecks('member')).toThrow();
  });

  it.each(roles)('keeps permission denials distinct from scoped and absent rows for %s', (role) => {
    const checks = crmRecordChecks(role);
    expect(new Set(checks.map(([route]) => route)).size).toBe(42);
    const elevated = role === 'owner' || role === 'admin';
    const guest = role === 'guest';
    const forbidden = elevated ? [] : ['crm.admin-usage', 'crm.admin-org'];
    if (guest || role === 'viewer') forbidden.push('crm.import-run');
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
    expect(checks.filter(([, status]) => status === 404)).toHaveLength(
      guest ? 26 : role === 'viewer' ? 17 : 18,
    );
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

  it('requires a visible Deals board and complete aggregates in the default pipeline', () => {
    const key = 'crm.pipeline-default';
    const dto = mockCrmRecord(key, 'member1') as Record<string, unknown>;
    for (const patch of [
      { dealBoards: [] },
      { summary: { openCount: 2 } },
      { period: 'unknown' },
      { forecast: [{}] },
      { funnel: [{ count: 2 }] },
    ]) {
      expect(validCrmRecordRead(key, { ...dto, ...patch }, 'member1')).toBe(false);
    }
    expect(validCrmRecordRead(key, dto, 'guest')).toBe(false);
    expect(validCrmRecordRead('crm.pipeline', dto, 'owner', id)).toBe(false);
  });

  it('checks CRM organization, customer and Projects response fields', () => {
    const dto = (route: string) => mockCrmRecord(route, 'owner', id) as Record<string, unknown>;
    expect(validCrmRecordRead('crm.admin-org', { ...dto('crm.admin-org'), slug: 'other' }, 'owner')).toBe(
      false,
    );
    expect(validCrmRecordRead('crm.wms-customers', [{ id, name: 'Customer', code: 'C1' }], 'viewer')).toBe(
      false,
    );
    expect(
      validCrmRecordRead(
        'crm.project-options',
        { ...dto('crm.project-options'), projects: [{ id, name: 'Demo', key: 'P', statuses: [{}] }] },
        'owner',
      ),
    ).toBe(false);
    for (const patch of [
      { available: false },
      { work: { projects: [], tasks: [{}], openTasks: 1 } },
      { target: { id, title: 'Demo', type: 'other' } },
    ]) {
      expect(
        validCrmRecordRead('crm.item-projects', { ...dto('crm.item-projects'), ...patch }, 'owner', id),
      ).toBe(false);
    }
  });

  it('rejects out-of-scope parent and child data in otherwise valid responses', () => {
    for (const route of [
      'crm.workspace',
      'crm.workspace-tree',
      'crm.board-full',
      'crm.item',
      'crm.item-subscribers',
      'crm.item-projects',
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
