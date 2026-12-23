/**
 * The deal won recipe with `action: 'create_program'` (docs/programs/SPEC.md 6.2, 8.4): two
 * events for the same won deal at the same moment make exactly one program, a later retry is
 * skipped with the program's key, and existing project recipes still make projects only.
 * Runs in a throwaway org on the program clock fixed at 2026-11-25.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crmRecord } from '@/test/crm-record';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '@/server/domain/_shared';

const ready = await databaseReady([
  'pm.projects',
  'pm.builds',
  'pm.program_settings',
  'core.record_links',
  'pm.record_trigger_runs',
]);

describe.skipIf(!ready)('record triggers: start a program from a won deal', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let triggers: typeof import('./record-triggers');
  let programs: typeof import('@/server/domain/programs');

  beforeAll(async () => {
    triggers = await import('./record-triggers');
    programs = await import('@/server/domain/programs');
    programs.setProgramClock(() => new Date('2026-11-25T15:00:00Z'));
    org = await createTestOrg('deal-won-program');
    owner = await org.member('owner', 'Maya Owner');
    await org.query(
      `insert into pm.org_calendar (org_id, timezone, working_days) values ($1, 'America/Chicago', '{1,2,3,4,5}')`,
      [org.orgId],
    );
  });

  afterAll(async () => {
    programs?.resetProgramClock();
    await org?.destroy();
  });

  const actor = (): DomainContext => ({
    ...owner,
    userName: 'Automation',
    orgRole: 'owner',
    actorKind: 'automation',
    automationDepth: 1,
  });

  it('makes one program for two events at once, then skips a retry', async () => {
    const deal = { id: await crmRecord(org), title: 'Gripwell Safety Supply · Glove kitting program' };
    const config = { action: 'create_program' as const, ownerId: owner.userId };
    const results = await Promise.all([
      triggers.fireDealWonForTest(actor(), config, deal, randomUUID()),
      triggers.fireDealWonForTest(actor(), config, deal, randomUUID()),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const made = await org.query<{ key: string; kind: string; crm_item_id: string | null }>(
      `select key, kind, crm_item_id::text from pm.projects where org_id = $1 and deleted_at is null and kind = 'program'`,
      [org.orgId],
    );
    expect(made).toHaveLength(1);
    expect(made[0]!.crm_item_id).toBe(deal.id);
    const edges = await org.query<{ relation: string }>(
      `select relation from core.record_links where org_id = $1 and ((to_type = 'crm_deal' and to_id = $2) or (from_type = 'crm_deal' and from_id = $2))`,
      [org.orgId, deal.id],
    );
    expect(edges.map((edge) => edge.relation)).toContain('created_from');
    expect(await triggers.fireDealWonForTest(actor(), config, deal, randomUUID())).toBe(false);
    const after = await org.query(
      `select 1 from pm.projects where org_id = $1 and kind = 'program' and deleted_at is null`,
      [org.orgId],
    );
    expect(after).toHaveLength(1);
  });

  it('keeps the money role of the template or the copied program (F-194)', async () => {
    const { fixturePayload } = await import('@/server/domain/programs/fixture');
    const base = fixturePayload({
      key: 'MROL',
      name: 'Money role',
      ownerId: owner.userId,
      startDate: '2026-11-25',
      withSchedule: false,
    });
    await programs.createProgram(owner, { ...base, priceCard: { ...base.priceCard, rules: [] } });
    await org.query(
      `update pm.program_settings set money_min_role = 'owner'
        where program_id = (select id from pm.projects where org_id = $1 and key = 'MROL')`,
      [org.orgId],
    );
    const { templateId } = await programs.saveProgramTemplate(owner, 'MROL', { name: 'Money role' });
    for (const from of [{ programTemplateId: templateId }, { copyProgramKey: 'MROL' }]) {
      const deal = { id: await crmRecord(org), title: 'Won deal' };
      const config = { action: 'create_program' as const, ownerId: owner.userId, ...from };
      expect(await triggers.fireDealWonForTest(actor(), config, deal, randomUUID())).toBe(true);
      const [made] = await org.query<{ role: string }>(
        `select s.money_min_role as role from pm.program_settings s
           join pm.projects p on p.id = s.program_id where p.org_id = $1 and p.crm_item_id = $2`,
        [org.orgId, deal.id],
      );
      expect(made?.role).toBe('owner');
    }
  });

  it('fills in prices only when the person the recipe runs for may see them (F-193)', async () => {
    const { fixturePayload } = await import('@/server/domain/programs/fixture');
    const { addProjectMembers } = await import('@/server/domain/projects');
    const plain = await org.member('member', 'Pat Plain');
    const editor = await org.member('member', 'Edie Editor');
    const base = fixturePayload({
      key: 'HIDE',
      name: 'Hidden prices',
      ownerId: owner.userId,
      startDate: '2026-11-25',
      withSchedule: false,
    });
    await programs.createProgram(owner, { ...base, priceCard: { ...base.priceCard, rules: [] } });
    const [source] = await org.query<{ id: string }>(
      `select id from pm.projects where org_id = $1 and key = 'HIDE'`,
      [org.orgId],
    );
    await addProjectMembers(owner, source!.id, [{ userId: editor.userId, role: 'editor' }]);
    const { templateId } = await programs.saveProgramTemplate(owner, 'HIDE', { name: 'Hidden prices' });
    const priceLines = async (who: DomainContext, from: object) => {
      const deal = { id: await crmRecord(org), title: 'Won deal' };
      const config = { action: 'create_program' as const, ...from };
      const runner = { ...who, actorKind: 'automation' as const, automationDepth: 1 };
      expect(await triggers.fireDealWonForTest(runner, config, deal, randomUUID())).toBe(true);
      const [row] = await org.query<{ n: number }>(
        `select ((select count(*) from pm.price_card_lines l join pm.price_card_versions v on v.id = l.version_id
                   where v.program_id = p.id)
               + (select count(*) from pm.program_one_time_charges c where c.program_id = p.id))::int as n
           from pm.projects p where p.org_id = $1 and p.crm_item_id = $2`,
        [org.orgId, deal.id],
      );
      return row!.n;
    };
    for (const from of [{ programTemplateId: templateId }, { copyProgramKey: 'HIDE' }]) {
      expect(await priceLines(plain, from)).toBe(0);
      expect(await priceLines(editor, from)).toBeGreaterThan(0);
    }

    // Another person's recipe runs with that person's rights, so an edit needs the editor's own.
    const [recipe] = await org.query<{ id: string }>(
      `insert into pm.record_triggers (org_id, kind, name, config, created_by)
         values ($1, 'crm_deal_won', 'Owner recipe', '{"action":"create_program"}', $2) returning id`,
      [org.orgId, owner.userId],
    );
    for (const from of [{ programTemplateId: templateId }, { copyProgramKey: 'HIDE' }]) {
      const config = { ...from, ownerId: plain.userId };
      await expect(triggers.updateRecordTrigger(plain, recipe!.id, { config })).rejects.toThrow(
        'Money is hidden for your role.',
      );
    }
    await triggers.updateRecordTrigger(owner, recipe!.id, { config: { programTemplateId: templateId } });
    await expect(
      triggers.updateRecordTrigger(plain, recipe!.id, { config: { ownerId: plain.userId } }),
    ).rejects.toThrow('Money is hidden for your role.');
    await triggers.updateRecordTrigger(plain, recipe!.id, { enabled: false });
    await triggers.updateRecordTrigger(editor, recipe!.id, { config: { ownerId: editor.userId } });
  });

  it('reads the action from the stored config, defaulting to a project', () => {
    expect(triggers.dealWonAction({})).toBe('create_project');
    expect(triggers.dealWonAction({ action: 'create_project' })).toBe('create_project');
    expect(triggers.dealWonAction({ action: 'create_program' })).toBe('create_program');
    expect(triggers.dealWonAction({ action: 'something else' })).toBe('create_project');
  });
});
