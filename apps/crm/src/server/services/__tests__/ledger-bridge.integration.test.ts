/**
 * KitStak Ledger inside the CRM (docs/ledger/SPEC.md 9.6) against the dev Postgres: the Money tab
 * read, the header line, the Balance column worked out per reader, the write guard on that column,
 * the "An account is past due by N days" trigger, and failing soft when the preview gate is shut.
 * A view only Ledger (a real `core.entitlements` row) still shows money, read only (CR-4, F-127).
 *
 * Orgs, boards and automations are throwaway rows removed afterwards. Every Ledger row (customer,
 * link, invoice, role) is written inside a transaction that is rolled back, so the sent invoice
 * never reaches its commit time checks. Skipped when the database or the ledger schema is not up.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

async function ledgerInstalled(): Promise<boolean> {
  if (!(await databaseAvailable())) return false;
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 1_500,
  });
  try {
    await client.connect();
    const result = await client.query<{ ok: boolean }>(
      "select to_regclass('ledger.invoices') is not null and to_regclass('crm.customer_links') is not null as ok",
    );
    return result.rows[0]?.ok === true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

// Passes through to the real access check; one test forces view only to prove the scan asks for it.
vi.mock('@/server/entitlements', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/entitlements')>();
  return { ...actual, orgCrmAccess: vi.fn(actual.orgCrmAccess) };
});

const available = await ledgerInstalled();

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

class Rollback extends Error {}

describe.skipIf(!available)('KitStak Ledger in the CRM (integration)', async () => {
  const { sql } = await import('drizzle-orm');
  const { db } = await import('@/server/db');
  const { createWorkspace } = await import('../workspaces');
  const { createBoard, getBoardPayload } = await import('../boards');
  const { createItem, setCellValue } = await import('../items');
  const { createAutomation } = await import('../automations');
  const { listBoardItems } = await import('../item-reads');
  const { addLedgerBalanceColumn, getItemLedger, ledgerBalanceValues, runLedgerPastDueScan } =
    await import('../ledger-bridge');
  type Ctx = Awaited<ReturnType<typeof ctxFor>>;
  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let boardId: string;
  let groupIds: string[];
  let accountId: string;
  let otherAccountId: string;
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fixture = await createTestOrgs([
      { key: 'ledger', users: { owner: 'owner', approver: 'member', rep: 'member' } },
    ]);
    org = fixture.orgs.ledger as TestOrg;
    const owner = await ctxFor(org, 'owner');
    const workspace = await createWorkspace(owner, { name: 'Customers', color: 'blue', kind: 'open' });
    const board = await createBoard(owner, {
      workspaceId: workspace.id,
      name: 'Accounts',
      templateId: 'crm-accounts',
      privacy: 'main',
      withSampleData: false,
    });
    boardId = board.id;
    const payload = await getBoardPayload(owner, boardId, { limit: 50 });
    groupIds = payload.groups.map((group) => group.id);
    accountId = (await createItem(owner, boardId, { name: 'Apex Threads' })).id;
    otherAccountId = (await createItem(owner, boardId, { name: 'Not billed yet' })).id;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await fixture?.cleanup();
  });

  /** Runs `fn` with each person's context bound to one transaction, then rolls it all back. */
  async function inLedgerWorld<T>(fn: (as: (key: string) => Ctx, tx: Tx) => Promise<T>): Promise<T> {
    let result: T | undefined;
    await db
      .transaction(async (tx) => {
        const customer = await tx.execute<{ id: string }>(
          sql`insert into core.customers (org_id, code, name) values (${org.orgId}, 'APEX', 'Apex Threads') returning id::text as id`,
        );
        const customerId = (customer as unknown as { rows: { id: string }[] }).rows[0]!.id;
        await tx.execute(
          sql`insert into crm.customer_links (org_id, board_id, item_id, core_customer_id) values (${org.orgId}, ${boardId}, ${accountId}, ${customerId})`,
        );
        // Two sent invoices: one 40 days late, one not due yet. $12,400 and $600 open.
        await tx.execute(
          sql`insert into ledger.invoices (org_id, kind, number, status, customer_id, issue_date, due_date, subtotal_cents, total_cents, balance_cents)
              values (${org.orgId}, 'invoice', 'INV-9001', 'sent', ${customerId}, current_date - 70, current_date - 40, 1240000, 1240000, 1240000),
                     (${org.orgId}, 'invoice', 'INV-9002', 'sent', ${customerId}, current_date - 5, current_date + 25, 60000, 60000, 60000)`,
        );
        // The approver has a Ledger role without the money right: days and counts, no amounts.
        await tx.execute(
          sql`insert into ledger.member_roles (org_id, user_id, role) values (${org.orgId}, ${org.users.approver!.id}, 'approver')`,
        );
        const as = (key: string): Ctx => {
          const user = org.users[key]!;
          return {
            db: tx as unknown as Ctx['db'],
            orgId: org.orgId,
            userId: user.id,
            roles: [user.role],
          } as Ctx;
        };
        result = await fn(as, tx);
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });
    return result as T;
  }

  it('rechecks current invoice state and money rights for a payment confirmation', async () => {
    vi.stubEnv('KITSTAK_CRM_EVENTS_PREVIEW_ORG', org.orgId);
    try {
      await inLedgerWorld(async (as, tx) => {
        await tx.execute(sql`with paid as (update ledger.invoices set status='paid',balance_cents=0,applied_cents=total_cents
          where org_id=${org.orgId} and number='INV-9001' returning *)
          insert into crm.workflow_activity(org_id,kind,entity_id,customer_id,version,event_id,occurred_at)
          select org_id,'invoice.paid.v1',id::text,customer_id,version,gen_random_uuid(),now() from paid`);
        expect((await getItemLedger(as('owner'), accountId)).payments).toMatchObject([
          { number: 'INV-9001' },
        ]);
        expect((await getItemLedger(as('approver'), accountId)).payments).toBeUndefined();
        await tx.execute(
          sql`update ledger.invoices set version=version+1 where org_id=${org.orgId} and number='INV-9001'`,
        );
        expect((await getItemLedger(as('owner'), accountId)).payments).toBeUndefined();
      });
    } finally {
      vi.stubEnv('KITSTAK_CRM_EVENTS_PREVIEW_ORG', undefined);
    }
  });

  it('shows balance, past due, the oldest late invoice and the header line to the owner', async () => {
    const dto = await inLedgerWorld((as) => getItemLedger(as('owner'), accountId));
    expect(dto.available).toBe(true);
    expect(dto.moneyHidden).toBe(false);
    expect(dto.balance?.balanceCents).toBe('1300000');
    expect(dto.balance?.pastDueCents).toBe('1240000');
    expect(dto.balance?.openCount).toBe(2);
    expect(dto.balance?.oldestOpen).toMatchObject({ number: 'INV-9001', daysPastDue: 40 });
    expect(dto.headline).toBe('Owes $13,000 · 40 days past due');
    expect(dto.invoices.map((row) => row.number)).toEqual(['INV-9001', 'INV-9002']);
    expect(dto.invoices[0]?.url).toMatch(/\/invoices\/INV-9001$/);
    expect(dto.customerUrl).toContain('/customers/by-link?coreCustomerId=');
    expect(dto.balanceColumn).toEqual({ exists: false, canAdd: true });
  });

  it('gives a person without the money right days and counts, never an amount', async () => {
    const dto = await inLedgerWorld((as) => getItemLedger(as('approver'), accountId));
    expect(dto.available).toBe(true);
    expect(dto.moneyHidden).toBe(true);
    expect(dto.headline).toBe('40 days past due · 2 open invoices');
    expect(dto.balance?.balanceCents).toBeNull();
    expect(dto.invoices.every((row) => row.balanceCents === null && row.totalCents === null)).toBe(true);
    expect(dto.newInvoiceUrl).toBeNull();
    expect(JSON.stringify(dto)).not.toContain('1240000');
  });

  it('fails soft: no Ledger role, an account that is not a customer, a deal, and a shut preview gate', async () => {
    const [rep, notLinked] = await inLedgerWorld(
      async (as) =>
        [
          await getItemLedger(as('rep'), accountId),
          await getItemLedger(as('owner'), otherAccountId),
        ] as const,
    );
    expect(rep).toMatchObject({ available: false, reason: 'no_access', headline: null, invoices: [] });
    expect(notLinked).toMatchObject({ available: false, reason: 'not_linked' });
    expect(notLinked.balanceColumn.canAdd).toBe(true);

    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    try {
      const locked = await inLedgerWorld((as) => getItemLedger(as('owner'), accountId));
      expect(locked).toMatchObject({ available: false, reason: 'locked', balance: null });
      const blank = await inLedgerWorld((as) =>
        ledgerBalanceValues(
          as('owner'),
          [accountId],
          [{ key: 'balance', type: 'currency', settings: { source: 'ledger_balance' } }],
        ),
      );
      expect(blank.get(accountId)).toEqual({ balance: null });
    } finally {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    }
  });

  it('adds a Balance column that is worked out per reader and cannot be typed into', async () => {
    await inLedgerWorld(async (as) => {
      const column = await addLedgerBalanceColumn(as('owner'), accountId);
      expect(column).toMatchObject({ type: 'currency', title: 'Balance' });
      expect((column.settings as { source?: string }).source).toBe('ledger_balance');
      await expect(addLedgerBalanceColumn(as('owner'), accountId)).rejects.toThrow(/already shows/);

      const ownerPage = await listBoardItems(as('owner'), boardId, { limit: 50 } as never);
      const ownerRow = ownerPage.items.find((row) => row.id === accountId);
      expect(ownerRow?.computed[column.key]).toEqual({ amount: 13000, currency: 'USD' });
      expect(ownerPage.items.find((row) => row.id === otherAccountId)?.computed[column.key]).toBeNull();

      const approverPage = await listBoardItems(as('approver'), boardId, { limit: 50 } as never);
      expect(approverPage.items.find((row) => row.id === accountId)?.computed[column.key]).toBeNull();

      const typed = await setCellValue(as('owner'), accountId, {
        columnKey: column.key,
        value: { amount: 1, currency: 'USD' },
      }).then(
        () => null,
        (error: unknown) => error as { details?: { issues?: { message: string }[] } },
      );
      expect(typed?.details?.issues?.[0]?.message).toBe('"Balance" comes from KitStak Ledger');
      const state = await getItemLedger(as('owner'), accountId);
      expect(state.balanceColumn).toEqual({ exists: true, canAdd: false });
    });
  });

  it('records only confirmed owner reviews, once per event, without generic automation actions', async () => {
    const { recordPaidReviews } = await import('../../automations-engine/paid-reviews');
    const { listAutomationRuns } = await import('../automations');
    const { runAutomationOnItem, listBoardRuns } = await import('../automations-center');
    vi.stubEnv('KITSTAK_CRM_EVENTS_PREVIEW_ORG', org.orgId);
    try {
      await inLedgerWorld(async (as, tx) => {
        const owner = as('owner');
        const input = {
          name: 'Payment review',
          enabled: true,
          trigger: { type: 'account_invoice_paid' as const, config: {} },
          conditions: [],
          actions: [{ type: 'record_payment_review' as const, config: {} }],
        };
        await tx.execute(sql`insert into core.entitlements(org_id,module,status,source)
        values (${org.orgId},'crm','active','manual'),(${org.orgId},'ledger','active','manual')
        on conflict(org_id,module) do update set status='active'`);
        await expect(createAutomation(as('approver'), boardId, input)).rejects.toThrow();
        await expect(
          createAutomation(owner, boardId, { ...input, actions: [{ type: 'archive_item', config: {} }] }),
        ).rejects.toThrow();
        const rule = await createAutomation(owner, boardId, input);
        await expect(
          runAutomationOnItem(owner, rule.id, { itemId: accountId, dryRun: false }),
        ).rejects.toThrow();
        const {
          rows: [invoice],
        } = await tx.execute<{ id: string; customer: string; version: number }>(sql`
          update ledger.invoices set status='paid',balance_cents=0,applied_cents=total_cents
          where org_id=${org.orgId} and number='INV-9001' returning id,customer_id as customer,version`);
        const now = new Date().toISOString();
        const event: Parameters<typeof recordPaidReviews>[1] = {
          tenantId: org.orgId,
          source: 'ledger',
          type: 'invoice.paid.v1',
          eventId: crypto.randomUUID(),
          entityType: 'invoice',
          entityId: invoice!.id,
          entityVersion: invoice!.version,
          actorId: null,
          occurredAt: now,
          payload: {
            invoiceId: invoice!.id,
            customerId: invoice!.customer,
            amountPaidCents: '1240000',
            balanceCents: '0',
            currency: 'USD',
            paidAt: now,
            sourceRefs: [],
          },
        };
        await recordPaidReviews(tx, { ...event, entityVersion: invoice!.version + 1 });
        await recordPaidReviews(tx, { ...event, occurredAt: '2020-01-01T00:00:00Z' });
        expect((await listAutomationRuns(owner, rule.id, { limit: 10 })).items).toHaveLength(0);
        await recordPaidReviews(tx, event);
        await recordPaidReviews(tx, event);
        const history = await listAutomationRuns(owner, rule.id, { limit: 10 });
        expect(history.items).toMatchObject([{ itemId: accountId, status: 'succeeded' }]);
        expect(JSON.stringify(history.items)).not.toContain('1240000');
        await expect(listAutomationRuns(as('approver'), rule.id, { limit: 10 })).rejects.toThrow();
        expect(
          (await listBoardRuns(as('approver'), boardId, { limit: 10, automationId: rule.id })).items,
        ).toEqual([]);
        const publicRule = await createAutomation(owner, boardId, {
          name: 'Standard',
          trigger: { type: 'item_created', config: {} },
          conditions: [],
          actions: [{ type: 'archive_item', config: {} }],
          enabled: false,
        });
        await tx.execute(sql`insert into crm.automation_runs(org_id,automation_id,board_id,item_id,status,created_at)
          values(${org.orgId},${publicRule.id},${boardId},${otherAccountId},'succeeded',now()-interval '1 day')`);
        const page = await listBoardRuns(as('approver'), boardId, { limit: 1 });
        expect(page.items).toMatchObject([{ automationId: publicRule.id }]);
        expect(page.nextCursor).toBeNull();
        await tx.execute(
          sql`update core.member set role='member' where organization_id=${org.orgId} and user_id=${owner.userId}`,
        );
        await recordPaidReviews(tx, { ...event, eventId: crypto.randomUUID() });
        const actual = await tx.execute(
          sql`select id from crm.automation_runs where automation_id=${rule.id}`,
        );
        expect(actual.rows).toHaveLength(1);
      });
    } finally {
      vi.stubEnv('KITSTAK_CRM_EVENTS_PREVIEW_ORG', '');
    }
  });

  it('runs "An account is past due by N days" once a day, only for accounts that late', async () => {
    const owner = await ctxFor(org, 'owner');
    const target = groupIds[1] ?? groupIds[0]!;
    const thirty = await createAutomation(owner, boardId, {
      name: 'Late 30 days',
      trigger: { type: 'account_past_due', config: { days: 30 } },
      conditions: [],
      actions: [{ type: 'move_to_group', config: { groupId: target } }],
      enabled: true,
    });
    await createAutomation(owner, boardId, {
      name: 'Late 60 days',
      trigger: { type: 'account_past_due', config: { days: 60 } },
      conditions: [],
      actions: [{ type: 'move_to_group', config: { groupId: target } }],
      enabled: true,
    });
    await inLedgerWorld(async (as, tx) => {
      const system = { ...as('owner'), userId: null };
      const first = await runLedgerPastDueScan(system, today);
      expect(first.automationsScanned).toBe(2);
      expect(first.runs.map((run) => [run.automationId, run.itemId])).toEqual([[thirty.id, accountId]]);
      const moved = await tx.execute<{ group_id: string }>(
        sql`select group_id::text from crm.items where id = ${accountId}`,
      );
      expect((moved as unknown as { rows: { group_id: string }[] }).rows[0]?.group_id).toBe(target);
      const again = await runLedgerPastDueScan(system, today);
      expect(again.runs).toHaveLength(0);
    });
  });

  it('runs no past due automation while the CRM is view only, though Ledger is open', async () => {
    const { orgCrmAccess } = await import('@/server/entitlements');
    const owner = await ctxFor(org, 'owner');
    await createAutomation(owner, boardId, {
      name: 'Late while view only',
      trigger: { type: 'account_past_due', config: { days: 1 } },
      conditions: [],
      actions: [{ type: 'move_to_group', config: { groupId: groupIds[0]! } }],
      enabled: true,
    });
    vi.mocked(orgCrmAccess).mockResolvedValueOnce('read_only');
    const summary = await inLedgerWorld((as) =>
      runLedgerPastDueScan({ ...as('owner'), userId: null }, today),
    );
    expect(vi.mocked(orgCrmAccess)).toHaveBeenCalledWith(org.orgId);
    expect(summary).toMatchObject({ automationsScanned: 0, runs: [] });
  });

  it('does nothing for the trigger when the preview gate is shut', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    try {
      const summary = await inLedgerWorld((as) =>
        runLedgerPastDueScan({ ...as('owner'), userId: null }, today),
      );
      expect(summary.runs).toHaveLength(0);
    } finally {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    }
  });
  describe('with a real Ledger entitlement (CR-4, F-127)', () => {
    async function withLedger<T>(status: 'trialing' | 'active', fn: () => Promise<T>): Promise<T> {
      const { eq, and } = await import('drizzle-orm');
      const { entitlements } = await import('@kitstak/db/schema');
      const { clearEntitlementsCache, setEntitlement } = await import('@kitstak/entitlements');
      const edb = db as unknown as import('@kitstak/entitlements').EntitlementsDb;
      const where = and(eq(entitlements.orgId, org.orgId), eq(entitlements.module, 'ledger'));
      await db.delete(entitlements).where(where);
      // A trial that ended yesterday is view only; an active plan is full access.
      await setEntitlement(edb, {
        orgId: org.orgId,
        module: 'ledger',
        status,
        source: status === 'trialing' ? 'trial' : 'manual',
        periodEnd: status === 'trialing' ? new Date(Date.now() - 24 * 60 * 60 * 1000) : null,
        seats: null,
        stripeSubscriptionId: null,
        stripePriceId: null,
      });
      clearEntitlementsCache();
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      try {
        return await fn();
      } finally {
        vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
        await db.delete(entitlements).where(where);
        clearEntitlementsCache();
      }
    }

    it('a view only Ledger shows the Money tab and balances read only, and refuses every write', async () => {
      const { orgCrmAccess } = await import('@/server/entitlements');
      await withLedger('trialing', () =>
        inLedgerWorld(async (as) => {
          const dto = await getItemLedger(as('owner'), accountId);
          expect(dto).toMatchObject({ available: true, readOnly: true, newInvoiceUrl: null });
          expect(dto.balance?.balanceCents).toBe('1300000');
          expect(dto.headline).toBe('Owes $13,000 · 40 days past due');
          expect(dto.balanceColumn.canAdd).toBe(false);

          const notLinked = await getItemLedger(as('owner'), otherAccountId);
          expect(notLinked).toMatchObject({ available: false, reason: 'not_linked', readOnly: true });

          const values = await ledgerBalanceValues(
            as('owner'),
            [accountId],
            [{ key: 'balance', type: 'currency', settings: { source: 'ledger_balance' } }],
          );
          expect(values.get(accountId)).toEqual({ balance: { amount: 13000, currency: 'USD' } });

          await expect(addLedgerBalanceColumn(as('owner'), accountId)).rejects.toThrow(/not open/);

          // The scan runs automations from Ledger data: a view only Ledger runs none.
          vi.mocked(orgCrmAccess).mockResolvedValueOnce('full');
          const summary = await runLedgerPastDueScan({ ...as('owner'), userId: null }, today);
          expect(summary).toMatchObject({ automationsScanned: 0, runs: [] });
        }),
      );
    });

    it('a full Ledger keeps the new invoice link and the Balance column offer', async () => {
      await withLedger('active', () =>
        inLedgerWorld(async (as) => {
          const dto = await getItemLedger(as('owner'), accountId);
          expect(dto).toMatchObject({ available: true, readOnly: false });
          expect(dto.newInvoiceUrl).toContain('/invoices/new?customer=');
          const notLinked = await getItemLedger(as('owner'), otherAccountId);
          expect(notLinked).toMatchObject({ reason: 'not_linked', readOnly: false });
        }),
      );
    });
  });
});
