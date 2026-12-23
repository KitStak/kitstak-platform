import fs from 'node:fs';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi, describe } from 'vitest';
import { approvedProjectSource, setSalesWorkflow } from '@kitstak/db/sales-workflows';
import { databaseAvailable, ctxFor, createTestOrgs, type TestOrg } from './db-fixture';

vi.setConfig({ testTimeout: 60000, hookTimeout: 90000 });
describe.skipIf(!(await databaseAvailable()))('CRM sales workflows', async () => {
  const { createWorkspace } = await import('../workspaces');
  const { createBoard, getBoardPayload } = await import('../boards');
  const { createItem } = await import('../items');
  const { quote } = await import('../quotes');
  const { setCustomerLink } = await import('../wms-link');
  const { startShipment } = await import('../deal-wms-client');
  const { customers } = await import('@kitstak/db/schema');
  const { commercialQuotes } = await import('@/server/db/schema');
  const { toAppError } = await import('../../http/errors');
  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let owner: Awaited<ReturnType<typeof ctxFor>>, viewer: typeof owner;
  let customerId: string, deal: string;
  let addDeal: (name: string, coreCustomerId: string) => Promise<string>;
  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fixture = await createTestOrgs([{ key: 'sales', users: { owner: 'owner', viewer: 'viewer' } }]);
    const org = fixture.orgs.sales as TestOrg;
    owner = await ctxFor(org, 'owner');
    viewer = await ctxFor(org, 'viewer');
    const { orgId, db } = owner;
    const workspace = await createWorkspace(owner, { name: 'Sales', color: 'blue', kind: 'open' });
    async function item(templateId: string, name: string) {
      const board = await createBoard(owner, {
        workspaceId: workspace.id,
        name,
        templateId,
        privacy: 'main',
        withSampleData: false,
      });
      const data = await getBoardPayload(owner, board.id, { limit: 10 });
      return (await createItem(owner, board.id, { name, groupId: data.groups[0]?.id })).id;
    }
    addDeal = async (name, coreCustomerId) => {
      const account = await item('crm-accounts', 'Example');
      await setCustomerLink(owner, account, { coreCustomerId });
      const id = await item('crm-deals', name);
      const values = {
        account: { itemIds: [account] },
        stage: { labelId: 'won' },
        deal_value: { amount: 572.5, currency: 'USD' },
      };
      await db.execute(
        sql`update crm.items set values=values||${JSON.stringify(values)}::jsonb where org_id=${orgId} and id=${id}`,
      );
      return id;
    };
    const customer = (
      await db.insert(customers).values({ orgId, code: 'QTE', name: 'Example', status: 'Active' }).returning()
    )[0]!;
    customerId = customer.id;
    deal = await addDeal('First order', customerId);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await fixture?.cleanup();
  });
  it('approves exactly the reviewed cents, keeps export standalone, and requires owner opt-in to offer conversion', async () => {
    const proposal = { title: 'First order', customerId, currency: 'USD', totalCents: '57250' };
    expect(await quote(owner, deal)).toMatchObject(proposal);
    await expect(quote(viewer, deal, proposal)).rejects.toThrow();
    await expect(quote(owner, deal, { ...proposal, totalCents: '57251' })).rejects.toThrow();
    for (const kind of ['deals', 'accounts']) {
      await owner.db.execute(
        sql`update crm.boards set archived_at=now() where org_id=${owner.orgId} and kind=${kind}`,
      );
      await expect(quote(owner, deal, proposal)).rejects.toThrow();
      await owner.db.execute(
        sql`update crm.boards set archived_at=null where org_id=${owner.orgId} and kind=${kind}`,
      );
    }
    const approved = await quote(owner, deal, proposal);
    expect(approved).toMatchObject({ projectUrl: null, priced: false, totalCents: '57250' });
    await expect(
      setSalesWorkflow(owner.db, owner.orgId, viewer.userId, 'crm.quotes.projects', true),
    ).rejects.toThrow();
    await setSalesWorkflow(owner.db, owner.orgId, owner.userId, 'crm.quotes.projects', true);
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('VERCEL_BRANCH_URL', 'crm-git-architecture-flow11-kitstakllc.vercel.app');
    expect(await quote(owner, deal)).toMatchObject({
      projectUrl: expect.stringContaining(
        'https://projects-git-architecture-flow11-kitstakllc.vercel.app/projects/from-quote/',
      ),
    });
  });
  it('keeps the customer name an approved quote had, and refuses any later change (DB-09)', async () => {
    const { orgId, userId, db } = owner;
    const customer = async (code: string, name: string) =>
      (await db.insert(customers).values({ orgId, code, name, status: 'Active' }).returning())[0]!.id;
    const approve = async (dealId: string, id: string, title: string) => {
      const saved = await quote(owner, dealId, {
        title,
        customerId: id,
        currency: 'USD',
        totalCents: '57250',
      });
      if (!('id' in saved)) throw Error('Not approved');
      return saved;
    };
    const wrong = await customer('QT1', 'Corner Store');
    const wrongDeal = await addDeal('Wrong order', wrong);
    const saved = await approve(wrongDeal, wrong, 'Wrong order');
    expect(saved.customer).toBe('Corner Store');

    await db.update(customers).set({ name: 'Corner Holdings' }).where(eq(customers.id, wrong));
    expect(await quote(owner, wrongDeal)).toMatchObject({ id: saved.id, customer: 'Corner Store' });
    expect(await approvedProjectSource(db, orgId, userId, saved.id)).toMatchObject({
      customer: 'Corner Store',
    });

    const right = await customer('QT2', 'Right Store');
    for (const change of [
      { customerId: right },
      { customerName: 'Right Store' },
      { customerName: null },
      { title: 'Other' },
      { totalCents: BigInt(1) },
      { estimateId: crypto.randomUUID() },
    ]) {
      const refused = await db
        .update(commercialQuotes)
        .set(change)
        .where(eq(commercialQuotes.id, saved.id))
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(toAppError(refused)).toMatchObject({
        code: 'CONFLICT',
        message: 'An approved quote is fixed. Make a new deal and approve its quote to correct it.',
      });
    }

    // The way to correct it: a new deal for the right customer, approved on its own. The first stays.
    const again = await approve(await addDeal('Right order', right), right, 'Right order');
    expect(again).toMatchObject({ customer: 'Right Store', title: 'Right order' });
    expect(await quote(owner, wrongDeal)).toMatchObject({ customer: 'Corner Store', title: 'Wrong order' });
  });
  it('gives quotes approved before the change the name of today, once (CRM 0012)', async () => {
    const { orgId, userId, db } = owner;
    const statements = fs
      .readFileSync(path.join(process.cwd(), 'drizzle/0012_quote_customer_name.sql'), 'utf8')
      .split('--> statement-breakpoint');
    // One transaction, rolled back: the run never touches another suite's rows for good.
    await expect(
      db.transaction(async (tx) => {
        const [old] = await tx
          .insert(commercialQuotes)
          .values({
            orgId,
            dealId: crypto.randomUUID(),
            customerId,
            title: 'Before 0012',
            totalCents: BigInt(100),
            currency: 'USD',
            approvedBy: userId!,
          })
          .returning();
        const run = async (name: string) => {
          await tx.update(customers).set({ name }).where(eq(customers.id, customerId));
          await tx.execute(sql`set constraints all immediate`);
          for (const statement of statements) await tx.execute(sql.raw(statement));
          const [row] = await tx.select().from(commercialQuotes).where(eq(commercialQuotes.id, old!.id));
          return row!.customerName;
        };
        expect(await run('Name today')).toBe('Name today');
        expect(await run('Name later')).toBe('Name today');
        throw Error('roll back');
      }),
    ).rejects.toThrow('roll back');
  });
  it('never ships by default, rolls back receipts and deduplicates retries', async () => {
    const { orgId, userId, db } = owner;
    const count = async () =>
      (
        await db.execute(sql`select e.id,d.processed_at from core.event_outbox e
 join core.event_deliveries d on d.org_id=e.org_id and d.event_id=e.id
 join core.order_requests r on r.org_id=e.org_id and r.id=e.id
 where e.org_id=${orgId} and e.kind='deal.won.v1' and d.consumer='wms' and e.entity_id=${deal} and r.target_id is null`)
      ).rows;
    await expect(startShipment(owner, deal)).rejects.toThrow();
    await setSalesWorkflow(db, orgId, userId, 'crm.wms.order_request', true);
    await expect(startShipment(viewer, deal)).rejects.toThrow();
    await expect(
      db.transaction(async (tx) => {
        await startShipment({ ...owner, db: tx }, deal);
        throw Error('cancel');
      }),
    ).rejects.toThrow('cancel');
    expect(await count()).toHaveLength(0);
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('VERCEL_BRANCH_URL', 'crm-git-architecture-flow11-kitstakllc.vercel.app');
    const link = await startShipment(owner, deal);
    expect(link.url).toContain(
      'https://wms-git-architecture-flow11-kitstakllc.vercel.app/orders/new?orderRequest=',
    );
    expect(await startShipment(owner, deal)).toEqual(link);
    expect(await count()).toMatchObject([{ processed_at: expect.anything() }]);
    await setSalesWorkflow(db, orgId, userId, 'crm.wms.order_request', false);
    await expect(startShipment(owner, deal)).rejects.toThrow();
  });
});
