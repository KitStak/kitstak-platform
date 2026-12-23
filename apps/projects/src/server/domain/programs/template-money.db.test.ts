/**
 * F-193: the prices saved in a program template show only to people who may see money on the program
 * it came from. F-194: a program made from another one, or from a template, keeps its money role.
 */
import { vi, afterAll, beforeAll, describe, expect, it } from 'vitest';
import { templateAssignment } from '@kitstak/db/member-roles';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { ProjectRole } from '@/lib/constants';
import type { DomainContext } from '../_shared';

vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgHasProjectsModule: async () => true,
}));

const ready = await databaseReady(['pm.projects', 'pm.templates', 'pm.program_settings']);
const TODAY = '2026-11-25';

describe.skipIf(!ready)('money in program templates and copies (F-193, F-194)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let editor: DomainContext;
  let viewer: DomainContext;
  let outsider: DomainContext;
  let programs: typeof import('./index');
  let gallery: typeof import('../templates');
  let fixture: typeof import('./fixture');
  let templateId = '';

  const programId = async (key: string) =>
    (
      await org.query<{ id: string }>(`select id from pm.projects where org_id = $1 and key = $2`, [
        org.orgId,
        key,
      ])
    )[0]!.id;
  const moneyRole = async (key: string) =>
    (
      await org.query<{ role: string }>(
        `select money_min_role as role from pm.program_settings where program_id = $1`,
        [await programId(key)],
      )
    )[0]!.role;
  const setMoneyRole = async (key: string, role: ProjectRole) =>
    org.query(`update pm.program_settings set money_min_role = $2 where program_id = $1`, [
      await programId(key),
      role,
    ]);
  const listed = async (ctx: DomainContext, id = templateId) =>
    (await programs.listProgramTemplates(ctx)).find((row) => row.id === id)!;
  const prefill = (ctx: DomainContext, id = templateId) => programs.wizardPrefill(ctx, { templateId: id });

  /** Without rate rules, so a copy depends on nothing but the plain card. */
  const make = async (key: string) => {
    const base = fixture.fixturePayload({
      key,
      name: `Gloves ${key}`,
      ownerId: owner.userId,
      startDate: TODAY,
      withSchedule: false,
    });
    await programs.createProgram(owner, { ...base, priceCard: { ...base.priceCard, rules: [] } });
  };

  const expectPrices = async (ctx: DomainContext, id = templateId) => {
    const row = await listed(ctx, id);
    expect(row.payload.card?.lines.length).toBeGreaterThan(0);
    expect(row.payload.oneTime).toHaveLength(1);
    expect(row.moneyHidden).not.toBe(true);
    const { priceCard } = await prefill(ctx, id);
    expect(priceCard.later).toBe(false);
    expect(priceCard.lines.length).toBeGreaterThan(0);
    expect(priceCard.oneTime).toHaveLength(1);
  };
  const expectNoPrices = async (ctx: DomainContext, id = templateId) => {
    const row = await listed(ctx, id);
    expect(row.payload.card).toBeNull();
    expect(row.payload.oneTime).toEqual([]);
    expect(row.moneyHidden).toBe(true);
    expect(row.payload.variants).toHaveLength(8);
    const { priceCard, variants } = await prefill(ctx, id);
    expect(priceCard).toMatchObject({ later: true, lines: [], rules: [], oneTime: [] });
    expect(variants.rows).toHaveLength(8);
  };

  beforeAll(async () => {
    programs = await import('./index');
    gallery = await import('../templates');
    fixture = await import('./fixture');
    const { addProjectMembers } = await import('../projects');
    programs.setProgramClock(() => new Date(`${TODAY}T15:00:00Z`));
    org = await createTestOrg('template-money');
    owner = await org.member('owner', 'Maya Owner');
    editor = await org.member('member', 'Edie Editor');
    viewer = await org.member('member', 'Vic Viewer');
    outsider = await org.member('member', 'Olly Outsider');
    await make('SRC');
    await addProjectMembers(owner, await programId('SRC'), [
      { userId: editor.userId, role: 'editor' },
      { userId: viewer.userId, role: 'viewer' },
    ]);
    templateId = (await programs.saveProgramTemplate(owner, 'SRC', { name: 'Priced' })).templateId;
  });

  afterAll(async () => {
    programs?.resetProgramClock();
    await org?.destroy();
  });

  it('shows saved prices to people who see money on the source program, and to nobody else', async () => {
    await expectPrices(owner);
    await expectPrices(editor);
    await expectNoPrices(viewer);
    await expectNoPrices(outsider);
  });

  it('follows the money role the source program has now', async () => {
    await setMoneyRole('SRC', 'owner');
    await expectPrices(owner);
    await expectNoPrices(editor);
    await setMoneyRole('SRC', 'viewer');
    await expectPrices(viewer);
    await expectNoPrices(outsider);
    await setMoneyRole('SRC', 'editor');
  });

  it('shows them to owners and admins only when the source program is deleted or gone', async () => {
    const admin = await org.member('admin', 'Ada Admin');
    const saved = await programs.saveProgramTemplate(owner, 'SRC', { name: 'Orphan' });
    await org.query(`update pm.templates set source_project_id = null where id = $1`, [saved.templateId]);
    await expectPrices(admin, saved.templateId);
    await expectNoPrices(editor, saved.templateId);

    await make('DEL');
    const { addProjectMembers } = await import('../projects');
    await addProjectMembers(owner, await programId('DEL'), [{ userId: editor.userId, role: 'editor' }]);
    const deleted = await programs.saveProgramTemplate(owner, 'DEL', { name: 'Deleted' });
    await expectPrices(editor, deleted.templateId);
    await org.query(`update pm.projects set deleted_at = now() where id = $1`, [await programId('DEL')]);
    await expectPrices(admin, deleted.templateId);
    await expectNoPrices(editor, deleted.templateId);
  });

  it('goes by the Projects role of an org admin who has a lower one there', async () => {
    const admin = await org.member('admin', 'Lou Lower');
    const lower: DomainContext = {
      ...admin,
      assignments: [templateAssignment('projects', 'projects.member', { project: 'all' })!],
    };
    const seen = await programs.seesMoneyFor(lower, [await programId('SRC')]);
    expect(seen.size).toBe(0);
    await expectNoPrices(lower);
    const full: DomainContext = {
      ...admin,
      assignments: [templateAssignment('projects', 'projects.admin', { project: 'all' })!],
    };
    await expectPrices(full);
  });

  it('never answers with the saved setup when a program template is renamed or restored', async () => {
    const renamed = await gallery.updateTemplate(outsider, templateId, {});
    expect(JSON.stringify(renamed)).not.toMatch(/unitPrice|amountCents|1\.95/);
    const restored = await gallery.restoreTemplate(outsider, templateId);
    expect(JSON.stringify(restored)).not.toMatch(/unitPrice|amountCents|1\.95/);
    await expectPrices(owner);
  });

  it.each(['owner', 'viewer'] as const)('a copy keeps the money role %s of its source', async (role) => {
    await setMoneyRole('SRC', role);
    const key = role === 'owner' ? 'CPO' : 'CPV';
    await programs.copyProgram(owner, 'SRC', { name: key, key, startDate: TODAY, include: {} });
    expect(await moneyRole(key)).toBe(role);
    await setMoneyRole('SRC', 'editor');
  });

  it('a copied editor sees no money when the source hides it from editors', async () => {
    await setMoneyRole('SRC', 'owner');
    await programs.copyProgram(owner, 'SRC', { name: 'Copy', key: 'CPE', startDate: TODAY, include: {} });
    expect((await programs.requireProgram(editor, 'CPE')).caps.seesMoney).toBe(false);
    await setMoneyRole('SRC', 'editor');
  });

  it('the wizard keeps the money role of the copied program or the template', async () => {
    await setMoneyRole('SRC', 'owner');
    const saved = await programs.saveProgramTemplate(owner, 'SRC', { name: 'Strict' });
    const start = async (key: string, input: Parameters<typeof programs.wizardPrefill>[1]) => {
      const payload = await programs.wizardPrefill(owner, input);
      await programs.createProgram(owner, {
        ...payload,
        basics: { ...payload.basics, name: key, key, startDate: TODAY },
      });
      return moneyRole(key);
    };
    expect(await start('WZC', { copyKey: 'SRC' })).toBe('owner');
    expect(await start('WZT', { templateId: saved.templateId })).toBe('owner');
    await setMoneyRole('SRC', 'editor');
  });

  it('a template gives the stricter of its saved role and the one its source has now', async () => {
    const loose = await programs.saveProgramTemplate(owner, 'SRC', { name: 'Saved as editor' });
    await setMoneyRole('SRC', 'owner');
    const from = async (key: string) => {
      const payload = await programs.wizardPrefill(owner, { templateId: loose.templateId });
      await programs.createProgram(owner, { ...payload, basics: { ...payload.basics, key } });
      return moneyRole(key);
    };
    expect(await from('TIG')).toBe('owner');
    await setMoneyRole('SRC', 'viewer');
    expect(await from('LOO')).toBe('editor');
    await setMoneyRole('SRC', 'editor');
    await org.query(`update pm.templates set source_project_id = null where id = $1`, [loose.templateId]);
    expect(await from('ORP')).toBe('owner');
  });

  it('a program or template picked and then left never makes a new program looser', async () => {
    await setMoneyRole('SRC', 'viewer');
    const base = fixture.fixturePayload({
      key: 'PIK',
      name: 'Pick',
      ownerId: owner.userId,
      startDate: TODAY,
    });
    await programs.createProgram(owner, { ...base, start: { mode: 'scratch', copyKey: 'SRC' } });
    expect(await moneyRole('PIK')).toBe('editor');
    await setMoneyRole('SRC', 'owner');
    await programs.createProgram(owner, {
      ...base,
      start: { mode: 'scratch', copyKey: 'SRC' },
      basics: { ...base.basics, key: 'PI2' },
    });
    expect(await moneyRole('PI2')).toBe('owner');
    await setMoneyRole('SRC', 'editor');
  });

  it('refuses to replace the saved setup of a program template through the project template action', async () => {
    await expect(gallery.updateTemplate(outsider, templateId, { payload: { statuses: [] } })).rejects.toThrow(
      'Save the program as a template again to change its setup.',
    );
    await expectPrices(owner);
  });

  it('shows money to program owners only when the source can no longer be read', async () => {
    const base = fixture.fixturePayload({
      key: 'LST',
      name: 'Lost',
      ownerId: owner.userId,
      startDate: TODAY,
    });
    await programs.createProgram(owner, { ...base, start: { mode: 'copy', copyKey: 'NOPE' } });
    expect(await moneyRole('LST')).toBe('owner');
    await programs.createProgram(owner, {
      ...base,
      start: { mode: 'template', templateId: 'not-a-template' },
      basics: { ...base.basics, key: 'LS2' },
    });
    expect(await moneyRole('LS2')).toBe('owner');
  });

  it('a program from scratch keeps the default', async () => {
    await make('NEW');
    expect(await moneyRole('NEW')).toBe('editor');
  });
});
