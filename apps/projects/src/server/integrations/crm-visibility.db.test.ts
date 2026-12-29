/**
 * The CRM board rule on every CRM read in Projects (AZ-03, F-137): a person sees a deal, account,
 * contact or update here only when the CRM would show them its board. Runs against the database.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '@/server/domain/_shared';
import { addLink } from '@/server/domain/links';
import { fixturePayload } from '@/server/domain/programs/fixture';
import { linkRecord } from '@/server/domain/programs/links';
import { createProgram } from '@/server/domain/programs/programs';
import { createProjectOperation } from '@/server/operations/projects';
import { crmRecordPrefill, dealFactsFor, getCrmItems, searchCrmItems } from './crm';
import { customer360 } from './customer360';
import { getRecordDetail } from './record-detail';

const ready = await databaseReady([
  'pm.projects',
  'crm.items',
  'crm.board_members',
  'crm.updates',
  'core.entitlements',
]);

describe.skipIf(!ready)('CRM board rule on Projects reads', () => {
  let org: TestOrg;
  let owner: DomainContext, member: DomainContext, leadsGuest: DomainContext, outsider: DomainContext;
  let project: { id: string; crmItemId: string | null; crmCustomerId: string | null };
  const ids = {
    workspace: randomUUID(),
    deals: randomUUID(),
    leads: randomUUID(),
    accounts: randomUUID(),
    contacts: randomUUID(),
    bigDeal: randomUUID(),
    lead: randomUUID(),
    account: randomUUID(),
    contact: randomUUID(),
  };

  const board = async (id: string, name: string, kind: string) => {
    await org.query(
      "insert into crm.boards(id,org_id,workspace_id,name,kind,position,privacy) values($1,$2,$3,$4,$5,'a0','private')",
      [id, org.orgId, ids.workspace, name, kind],
    );
    const group = randomUUID();
    await org.query(
      "insert into crm.groups(id,org_id,board_id,title,position) values($1,$2,$3,'Open','a0')",
      [group, org.orgId, id],
    );
    return group;
  };
  const item = (id: string, boardId: string, group: string, name: string, values: unknown) =>
    org.query(
      `insert into crm.items(id,org_id,board_id,group_id,name,position,"values") values($1,$2,$3,$4,$5,'a0',$6::jsonb)`,
      [id, org.orgId, boardId, group, name, JSON.stringify(values)],
    );
  const strip = (ctx: DomainContext) => customer360(ctx, project, { recentOrders: false });

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    org = await createTestOrg('crm-visibility');
    owner = await org.member('owner');
    member = await org.member('member');
    leadsGuest = await org.member('guest', 'Leads guest');
    outsider = await org.member('guest', 'Outside guest');
    await org.query(
      "insert into core.entitlements(org_id,module,status,source) values($1,'projects','active','manual'),($1,'crm','active','manual')",
      [org.orgId],
    );
    await org.query("insert into crm.workspaces(id,org_id,name,position) values($1,$2,'Sales','a0')", [
      ids.workspace,
      org.orgId,
    ]);
    const dealsGroup = await board(ids.deals, 'Deals', 'deals');
    const leadsGroup = await board(ids.leads, 'Leads', 'deals');
    const accountsGroup = await board(ids.accounts, 'Accounts', 'accounts');
    const contactsGroup = await board(ids.contacts, 'Contacts', 'contacts');
    await item(ids.contact, ids.contacts, contactsGroup, 'Dana Buyer', {
      email: { email: 'dana@buyer.example' },
    });
    await item(ids.account, ids.accounts, accountsGroup, 'Northwind', {
      contacts: { itemIds: [ids.contact] },
    });
    await item(ids.bigDeal, ids.deals, dealsGroup, 'Northwind master agreement', {
      deal_value: { amount: 420000, currency: 'USD' },
      account: { itemIds: [ids.account] },
      contacts: { itemIds: [ids.contact] },
    });
    await item(ids.lead, ids.leads, leadsGroup, 'Northwind pilot lead', {
      deal_value: { amount: 500, currency: 'USD' },
      account: { itemIds: [ids.account] },
    });
    await org.query(
      `insert into crm.updates(org_id,board_id,item_id,author_id,body,body_text) values($1,$2,$3,$4,'{}'::jsonb,'Board price floor agreed')`,
      [org.orgId, ids.deals, ids.bigDeal, owner.userId],
    );
    await org.query('insert into crm.board_members(org_id,board_id,user_id) values($1,$2,$3)', [
      org.orgId,
      ids.leads,
      leadsGuest.userId,
    ]);
    project = await createProjectOperation.run({ name: 'Northwind launch', crmItemId: ids.bigDeal }, owner);
    // Record detail is only read for a record some project or task links to.
    await addLink(owner, { projectId: project.id, targetType: 'crm_item', targetId: ids.bigDeal });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('shows an owner the whole CRM picture, as before', async () => {
    const data = await strip(owner);
    expect(data.crm?.headline).toMatchObject({ id: ids.bigDeal, amount: 420000, linked: true });
    expect(data.crm?.deals.map((deal) => deal.id).sort()).toEqual([ids.bigDeal, ids.lead].sort());
    expect(data.crm?.openPipeline).toBe(420500);
    expect(data.crm?.contacts).toMatchObject([{ id: ids.contact, email: 'dana@buyer.example' }]);
    expect(data.crm?.lastTouch?.text).toBe('Board price floor agreed');
    expect(data.account).toMatchObject({ id: ids.account, name: 'Northwind' });
    expect((await getRecordDetail(owner, 'crm_item', ids.bigDeal))?.title).toBe('Northwind master agreement');
    expect((await dealFactsFor(owner, ids.bigDeal))?.itemId).toBe(ids.bigDeal);
  });

  it('shows a guest on one board only that board: no deal, value, contact, update or total from another', async () => {
    const data = await strip(leadsGuest);
    expect(data.crm?.deals.map((deal) => deal.id)).toEqual([ids.lead]);
    expect(data.crm?.headline).toMatchObject({ id: ids.lead, amount: 500, linked: false });
    expect(data.crm?.openPipeline).toBe(500);
    expect(data.crm?.wonValue).toBe(0);
    expect(data.crm?.contacts).toEqual([]);
    expect(data.crm?.lastTouch).toBeNull();
    expect(data.account).toBeNull();
    const text = JSON.stringify(data);
    for (const hidden of [
      ids.bigDeal,
      'master agreement',
      '420000',
      '420500',
      'dana@buyer.example',
      'Dana Buyer',
      'price floor',
    ])
      expect(text).not.toContain(hidden);
  });

  it('opens a record only through a link on work the person can see (F-244)', async () => {
    await addLink(owner, { projectId: project.id, targetType: 'crm_item', targetId: ids.lead });
    expect(await getRecordDetail(leadsGuest, 'crm_item', ids.lead)).toBeNull();
    const shared = await createProjectOperation.run({ name: 'Pilot' }, owner);
    await org.query('insert into pm.project_members(org_id,project_id,user_id,role) values($1,$2,$3,$4)', [
      org.orgId,
      shared.id,
      leadsGuest.userId,
      'viewer',
    ]);
    expect(await getRecordDetail(leadsGuest, 'crm_item', ids.lead)).toBeNull();
    await addLink(owner, { projectId: shared.id, targetType: 'crm_item', targetId: ids.lead });
    expect((await getRecordDetail(leadsGuest, 'crm_item', ids.lead))?.title).toBe('Northwind pilot lead');
  });

  it('shows a guest with no CRM board no CRM part at all', async () => {
    const data = await strip(outsider);
    expect(data.crm).toBeNull();
    expect(data.account).toBeNull();
    expect(data.risks.filter((risk) => risk.app === 'crm')).toEqual([]);
  });

  it('applies the rule to record detail, lookups, the picker and deal facts', async () => {
    expect(await getRecordDetail(leadsGuest, 'crm_item', ids.bigDeal)).toBeNull();
    expect([...(await getCrmItems(leadsGuest, [ids.bigDeal, ids.lead], 'read')).keys()]).toEqual([ids.lead]);
    expect((await searchCrmItems(leadsGuest, { query: 'Northwind' })).map((row) => row.id)).toEqual([
      ids.lead,
    ]);
    expect(await dealFactsFor(leadsGuest, ids.bigDeal)).toBeNull();
    // A visible deal does not carry its account from a board the person cannot see.
    expect(await dealFactsFor(owner, ids.lead)).toMatchObject({
      accountItemId: ids.account,
      accountName: 'Northwind',
    });
    const guestFacts = await dealFactsFor(leadsGuest, ids.lead);
    expect(guestFacts).toMatchObject({
      itemId: ids.lead,
      accountItemId: null,
      accountName: null,
      coreCustomerId: null,
    });
    expect(JSON.stringify(guestFacts)).not.toContain(ids.account);
    expect((await crmRecordPrefill(leadsGuest, ids.lead))?.customer).toBeNull();
    expect((await searchCrmItems(outsider, { query: 'Northwind' })).length).toBe(0);
    // A member reaches main boards of an open workspace, not these private ones.
    expect((await searchCrmItems(member, { query: 'Northwind' })).length).toBe(0);
    expect((await getCrmItems(member, [ids.bigDeal], 'read')).size).toBe(0);
  });

  it('does not let a person link a record on a board they cannot see', async () => {
    await expect(
      addLink(member, { projectId: project.id, targetType: 'crm_item', targetId: ids.lead }),
    ).rejects.toThrow(/CRM record/);
    await org.query('insert into crm.board_members(org_id,board_id,user_id) values($1,$2,$3)', [
      org.orgId,
      ids.leads,
      member.userId,
    ]);
    const viaBoard: DomainContext = { ...member };
    await addLink(viaBoard, { projectId: project.id, targetType: 'crm_item', targetId: ids.lead });
    expect(
      await org.query(
        "select target_id from pm.integration_links where project_id=$1 and target_type='crm_item'",
        [project.id],
      ),
    ).toContainEqual({ target_id: ids.lead });
  });

  it('does not let a person make a program for a CRM account on a board they cannot see', async () => {
    const payload = (ctx: DomainContext, key: string) =>
      fixturePayload({
        key,
        name: 'Northwind kits',
        ownerId: ctx.userId,
        startDate: '2026-01-05',
        withSchedule: false,
      });
    const programLinks = () =>
      org.query("select to_id as id from core.record_links where org_id=$1 and to_type='crm_account'", [
        org.orgId,
      ]);
    const programs = () =>
      org.query('select key from pm.projects where org_id=$1 and key like $2', [org.orgId, 'NW%']);
    // As the client of the program.
    const asClient = payload(member, 'NWA');
    await expect(
      createProgram(member, {
        ...asClient,
        basics: { ...asClient.basics, customer: { kind: 'crm_account', id: ids.account } },
      }),
    ).rejects.toThrow(/CRM record/);
    // As a bare link, with no client chosen.
    const asLink = payload(member, 'NWB');
    await expect(
      createProgram(member, { ...asLink, links: { ...asLink.links, crmAccountId: ids.account } }),
    ).rejects.toThrow(/CRM record/);
    // A deal is not taken as an account, and an id from nowhere reads the same.
    await expect(
      createProgram(owner, { ...asLink, links: { ...asLink.links, crmAccountId: ids.bigDeal } }),
    ).rejects.toThrow(/CRM record/);
    await expect(
      createProgram(owner, { ...asLink, links: { ...asLink.links, crmAccountId: randomUUID() } }),
    ).rejects.toThrow(/CRM record/);
    // An account sent as the deal is refused too, not dropped from the program without a word.
    await expect(
      createProgram(owner, { ...asLink, links: { ...asLink.links, crmDealId: ids.account } }),
    ).rejects.toThrow(/CRM record/);
    expect(await programs()).toEqual([]);
    expect(await programLinks()).toEqual([]);
    // The owner sees the board, so the link is made.
    const allowed = payload(owner, 'NWC');
    await createProgram(owner, { ...allowed, links: { ...allowed.links, crmAccountId: ids.account } });
    expect(await programLinks()).toEqual([{ id: ids.account }]);
  });

  it('does not let a program editor link a CRM record on a board they cannot see', async () => {
    const mine = await createProgram(
      member,
      fixturePayload({
        key: 'NWL',
        name: 'Northwind links',
        ownerId: member.userId,
        startDate: '2026-01-05',
        withSchedule: false,
      }),
    );
    const [row] = await org.query<{ id: string }>('select id from pm.projects where org_id=$1 and key=$2', [
      org.orgId,
      mine.key,
    ]);
    const program = { type: 'pm_program', id: row!.id } as const;
    const stored = () =>
      org.query(
        "select from_id, to_id from core.record_links where org_id=$1 and 'pm_program' in (from_type, to_type) and $2 in (from_id, to_id) and (from_type like 'crm%' or to_type like 'crm%')",
        [org.orgId, program.id],
      );
    const refused = [
      [member, { type: 'crm_account', id: ids.account }],
      [member, { type: 'crm_deal', id: ids.bigDeal }],
      // An id from nowhere, and a record of the other kind, read the same.
      [owner, { type: 'crm_account', id: randomUUID() }],
      [owner, { type: 'crm_deal', id: randomUUID() }],
      [owner, { type: 'crm_account', id: ids.bigDeal }],
      [owner, { type: 'crm_deal', id: ids.account }],
    ] as const;
    const answers: string[] = [];
    for (const [ctx, record] of refused)
      for (const [from, to] of [
        [program, record],
        [record, program],
      ] as const)
        answers.push(
          await linkRecord(ctx, from, to).then(
            () => `saved ${record.type}`,
            (error: Error) => error.message,
          ),
        );
    expect(new Set(answers)).toEqual(new Set(['That CRM record is not available in this workspace.']));
    expect(await stored()).toEqual([]);
    // The owner sees both boards, so both links are made.
    await linkRecord(owner, program, { type: 'crm_account', id: ids.account });
    await linkRecord(owner, program, { type: 'crm_deal', id: ids.bigDeal });
    expect(await stored()).toHaveLength(2);
  });

  it('goes by the organization membership, not the role the Projects context carries', async () => {
    // With Core roles for Projects, `orgRole` holds the Projects role (a guest can be a Projects admin).
    const raised: DomainContext = { ...leadsGuest, orgRole: 'admin' };
    expect([...(await getCrmItems(raised, [ids.bigDeal, ids.lead], 'read')).keys()]).toEqual([ids.lead]);
    const lowered: DomainContext = { ...owner, orgRole: 'guest' };
    expect((await getCrmItems(lowered, [ids.bigDeal], 'read')).size).toBe(1);
  });

  it('gives a member with a custom role that holds read all no private board', async () => {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'crm');
    try {
      const person = await org.member('member', 'Custom role member');
      const roleId = randomUUID();
      await org.query("insert into core.roles(id,org_id,app,label) values($1,$2,'crm','Sales reader')", [
        roleId,
        org.orgId,
      ]);
      await org.query(
        "insert into core.role_permissions(role_id,permission) values($1,'crm.boards.read'),($1,'crm.items.read'),($1,'crm.boards.read_all')",
        [roleId],
      );
      await org.query("insert into core.member_roles(org_id,user_id,app,role_id) values($1,$2,'crm',$3)", [
        org.orgId,
        person.userId,
        roleId,
      ]);
      // Read all needs the owner or admin role as well as the permission, as in the CRM.
      expect((await getCrmItems(person, [ids.bigDeal, ids.lead], 'read')).size).toBe(0);
      expect((await searchCrmItems(person, { query: 'Northwind' })).length).toBe(0);
      expect((await strip(person)).crm).toBeNull();
      await org.query('insert into crm.board_members(org_id,board_id,user_id) values($1,$2,$3)', [
        org.orgId,
        ids.leads,
        person.userId,
      ]);
      expect([...(await getCrmItems({ ...person }, [ids.bigDeal, ids.lead], 'read')).keys()]).toEqual([
        ids.lead,
      ]);
    } finally {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
    }
  });

  it('keeps jobs and automations reading for the organization', async () => {
    const job: DomainContext = { ...outsider, actorKind: 'automation' };
    expect([...(await getCrmItems(job, [ids.bigDeal])).keys()]).toEqual([ids.bigDeal]);
  });
});
