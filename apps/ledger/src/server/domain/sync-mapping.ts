/**
 * The mapping wizard (docs/ledger/SPEC.md 8.2): runs once and can be edited.
 *   1. Accounts: each Ledger account matched to a QuickBooks account by number, then name (or its
 *      role, like Accounts Receivable), or "Create it in QuickBooks" (made when saved). When QuickBooks
 *      says the number or name is taken, the same account (number, name and type) is matched; anything
 *      else stops the save with the fix in plain words, never a match to an account of another type.
 *   2. Terms: matched by name, or made on first send.
 *   3. Customers and vendors: matched by name, then email; unmatched ones are made on first send.
 *      A vendor named like a customer goes as "Name (vendor)".
 *   4. Already in QuickBooks: open invoices and bills that came in with the opening (7.2) are found
 *      there by number, so later payments link to them. They are never sent.
 *   5. Start date and sales tax approach.
 * Saving records the matches in `sync_objects` and the external refs, sets `mapped_at`, and queues
 * everything from the start date.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid } from '@/server/errors';
import { isSyncError, SyncError } from '@/server/sync/errors';
import {
  accountClash,
  remoteAccountKind,
  suggestAccount,
  suggestParty,
  vendorDisplayName,
  type AccountSuggestion,
  type LocalAccount,
  type PartySuggestion,
} from '@/server/sync/matching';
import type { AccountingProvider } from '@/server/sync/provider';
import { getProvider } from '@/server/sync/registry';
import { requestIdFor } from '@/server/sync/rules';
import {
  TAX_MODES,
  type RemoteAccount,
  type RemoteParty,
  type RemoteTerm,
  type TaxMode,
} from '@/server/sync/types';
import { requireRight } from './access';
import { logActivity } from './activity';
import { defaultStartDate } from './sync-connection';
import { loadConnection, openConnection, PROVIDER, saveObject, writeExternalRef } from './sync-core';
import { queueRange } from './sync-resend';
import type { DomainContext } from './_shared';

export interface WizardAccount extends LocalAccount {
  readonly current: string | null;
  readonly suggestion: AccountSuggestion;
  readonly used: boolean;
}

export interface WizardParty {
  readonly kind: 'customer' | 'vendor';
  readonly id: string;
  readonly name: string;
  readonly displayName: string;
  readonly email: string | null;
  readonly current: string | null;
  readonly suggestion: PartySuggestion;
}

export interface WizardOpening {
  readonly kind: 'invoice' | 'bill';
  readonly id: string;
  readonly number: string;
  readonly party: string;
  readonly date: string;
  readonly balanceCents: string;
  readonly current: string | null;
  /** Found in QuickBooks by number. */
  readonly found: string | null;
}

export interface WizardData {
  readonly companyName: string;
  readonly accounts: readonly WizardAccount[];
  readonly remoteAccounts: readonly RemoteAccount[];
  readonly terms: readonly {
    readonly id: string;
    readonly name: string;
    readonly current: string | null;
    readonly suggestion: string | null;
  }[];
  readonly remoteTerms: readonly RemoteTerm[];
  readonly parties: readonly WizardParty[];
  readonly remoteCustomers: readonly RemoteParty[];
  readonly remoteVendors: readonly RemoteParty[];
  readonly openings: readonly WizardOpening[];
  readonly startDate: string;
  readonly taxMode: TaxMode;
  readonly mappedAt: string | null;
}

const norm = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Everything the wizard shows, with the remote company's lists read live. */
export const mappingWizard = scoped(async function mappingWizard(
  ctx: DomainContext,
  provider: AccountingProvider = getProvider(PROVIDER),
): Promise<WizardData> {
  await requireRight(ctx, 'sync:manage');
  const connection = await loadConnection(db, ctx);
  if (!connection || connection.status === 'disconnected' || connection.status === 'needs_reconnect')
    throw conflict('Connect QuickBooks first.');
  const conn = await openConnection(ctx, provider);
  const [remoteAccounts, remoteTerms, remoteCustomers, remoteVendors] = [
    await provider.listAccounts(conn),
    await provider.listTerms(conn),
    await provider.listCustomers(conn),
    await provider.listVendors(conn),
  ];
  const known = await db.execute<{ local_type: string; local_id: string; remote_id: string | null }>(
    sql`select local_type, local_id, remote_id from ledger.sync_objects where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type in ('account', 'term', 'customer', 'vendor', 'invoice', 'bill')`,
  );
  const current = new Map(known.rows.map((row) => [`${row.local_type}:${row.local_id}`, row.remote_id]));
  const accounts = await db.execute<{
    id: string;
    number: string;
    name: string;
    type: string;
    subtype: string;
    system_key: string | null;
    used: boolean;
  }>(
    sql`select a.id, a.number, a.name, a.type, a.subtype, a.system_key,
               exists (select 1 from ledger.account_month_totals t where t.org_id = a.org_id and t.account_id = a.id) as used
          from ledger.accounts a where a.org_id = ${ctx.orgId}::uuid and a.archived_at is null order by a.number`,
  );
  const terms = await db.execute<{ id: string; name: string }>(
    sql`select id, name from ledger.terms where org_id = ${ctx.orgId}::uuid and active order by name`,
  );
  const customers = await db.execute<{ id: string; name: string; email: string | null }>(
    sql`select c.id, c.name, coalesce(p.billing_emails[1], c.contact_email) as email from core.customers c join ledger.customer_profiles p on p.customer_id = c.id and p.org_id = c.org_id
         where c.org_id = ${ctx.orgId}::uuid and c.deleted_at is null order by c.name`,
  );
  const vendors = await db.execute<{ id: string; name: string; email: string | null }>(
    sql`select v.id, v.name, v.email from core.vendors v join ledger.vendor_profiles p on p.vendor_id = v.id and p.org_id = v.org_id where v.org_id = ${ctx.orgId}::uuid and v.archived_at is null and v.deleted_at is null order by v.name`,
  );
  const customerNames = customers.rows.map((row) => row.name);
  const openings = await db.execute<{
    kind: 'invoice' | 'bill';
    id: string;
    number: string;
    party: string;
    date: string;
    balance: string;
  }>(
    sql`select 'invoice' as kind, i.id, i.number, c.name as party, i.issue_date::text as date, i.balance_cents::text as balance
          from ledger.invoices i join core.customers c on c.id = i.customer_id
         where i.org_id = ${ctx.orgId}::uuid and exists (select 1 from ledger.journal_entries e where e.org_id = i.org_id and e.source_type = 'opening' and e.source_id = i.id)
        union all
        select 'bill', b.id, coalesce(nullif(b.vendor_ref, ''), b.number), v.name, b.bill_date::text, b.balance_cents::text
          from ledger.bills b join core.vendors v on v.id = b.vendor_id
         where b.org_id = ${ctx.orgId}::uuid and exists (select 1 from ledger.journal_entries e where e.org_id = b.org_id and e.source_type = 'opening' and e.source_id = b.id)
        order by 1, 3`,
  );
  const openingRows: WizardOpening[] = [];
  for (const row of openings.rows) {
    const mine = current.get(`${row.kind}:${row.id}`) ?? null;
    const found = mine ? null : await provider.findByNumber(conn, row.kind, row.number).catch(() => null);
    openingRows.push({
      kind: row.kind,
      id: row.id,
      number: row.number,
      party: row.party,
      date: row.date,
      balanceCents: row.balance,
      current: mine,
      found: found?.id ?? null,
    });
  }
  return {
    companyName: connection.companyName ?? 'QuickBooks',
    remoteAccounts,
    accounts: accounts.rows.map((row) => {
      const local: LocalAccount = {
        id: row.id,
        number: row.number,
        name: row.name,
        type: row.type,
        subtype: row.subtype,
        systemKey: row.system_key,
      };
      return {
        ...local,
        used: row.used,
        current: current.get(`account:${row.id}`) ?? null,
        suggestion: suggestAccount(local, remoteAccounts),
      };
    }),
    remoteTerms,
    terms: terms.rows.map((row) => ({
      id: row.id,
      name: row.name,
      current: current.get(`term:${row.id}`) ?? null,
      suggestion: remoteTerms.find((t) => norm(t.name) === norm(row.name))?.id ?? null,
    })),
    remoteCustomers,
    remoteVendors,
    parties: [
      ...customers.rows.map((row): WizardParty => ({
        kind: 'customer',
        id: row.id,
        name: row.name,
        displayName: row.name,
        email: row.email,
        current: current.get(`customer:${row.id}`) ?? null,
        suggestion: suggestParty(row, remoteCustomers),
      })),
      ...vendors.rows.map((row): WizardParty => {
        const displayName = vendorDisplayName(row.name, customerNames);
        return {
          kind: 'vendor',
          id: row.id,
          name: row.name,
          displayName,
          email: row.email,
          current: current.get(`vendor:${row.id}`) ?? null,
          suggestion: suggestParty(row, remoteVendors, displayName),
        };
      }),
    ],
    openings: openingRows,
    startDate: connection.startDate ?? (await defaultStartDate(ctx)),
    taxMode: connection.taxMode,
    mappedAt: connection.mappedAt,
  };
});

export interface MappingInput {
  /** remote id, "create", or "skip" (left out for now: a record using it waits until it is matched). */
  readonly accounts: readonly { readonly id: string; readonly choice: string }[];
  /** remote id, or "create" (made on first send). */
  readonly terms: readonly { readonly id: string; readonly choice: string }[];
  readonly parties: readonly {
    readonly kind: 'customer' | 'vendor';
    readonly id: string;
    readonly choice: string;
  }[];
  /** remote id, or "" when it is not in QuickBooks. */
  readonly openings: readonly {
    readonly kind: 'invoice' | 'bill';
    readonly id: string;
    readonly choice: string;
  }[];
  readonly startDate: string;
  readonly taxMode: TaxMode;
}

export interface MappingSaved {
  readonly created: number;
  readonly queued: number;
}

/** Saves the wizard. Accounts to create are made in QuickBooks now, so a refusal shows here. */
export const saveMapping = scoped(async function saveMapping(
  ctx: DomainContext,
  input: MappingInput,
  provider: AccountingProvider = getProvider(PROVIDER),
): Promise<MappingSaved> {
  await requireRight(ctx, 'sync:manage');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate))
    throw invalid('Pick a start date.', { startDate: 'Pick a date.' });
  if (!TAX_MODES.includes(input.taxMode))
    throw invalid('Pick how sales tax goes to QuickBooks.', { taxMode: 'Pick one.' });
  const connection = await loadConnection(db, ctx);
  if (!connection || connection.status === 'disconnected' || connection.status === 'needs_reconnect')
    throw conflict('Connect QuickBooks first.');
  const conn = await openConnection(ctx, provider);
  const remote = new Map((await provider.listAccounts(conn)).map((row) => [row.id, row]));
  const local = await db.execute<{
    id: string;
    number: string;
    name: string;
    type: string;
    subtype: string;
    system_key: string | null;
  }>(
    sql`select id, number, name, type, subtype, system_key from ledger.accounts where org_id = ${ctx.orgId}::uuid`,
  );
  const byId = new Map(local.rows.map((row) => [row.id, row]));
  const missingRoles = ['ar', 'ap', 'undeposited']
    .map((key) => local.rows.find((row) => row.system_key === key))
    .filter(
      (row) =>
        row &&
        !input.accounts.some(
          (choice) => choice.id === row.id && choice.choice !== 'create' && remote.has(choice.choice),
        ),
    );
  if (missingRoles.length > 0)
    throw invalid(
      `Match ${missingRoles.map((row) => `${row!.number} ${row!.name}`).join(', ')} to the QuickBooks account of the same kind. QuickBooks keeps those itself, so Ledger cannot create them.`,
      { accounts: 'Match these.' },
    );
  // QuickBooks keeps a customer's unused money as a minus in Accounts Receivable, with no account of its own,
  // so Customer credits must go there too or the customer's balance and the totals check differ (SPEC 8.2).
  const credits = local.rows.find((row) => row.system_key === 'customer_credit');
  const creditsChoice = credits
    ? input.accounts.find((choice) => choice.id === credits.id)?.choice
    : undefined;
  if (credits && remote.get(creditsChoice ?? '')?.type !== 'Accounts Receivable') {
    throw invalid(
      `Match ${credits.number} ${credits.name} to the QuickBooks Accounts Receivable account. QuickBooks keeps money a customer paid ahead in Accounts Receivable, not in an account of its own.`,
      { accounts: 'Match this.' },
    );
  }
  let created = 0;
  const chosen: { id: string; remoteId: string; label: string }[] = [];
  const clashes: string[] = [];
  for (const choice of input.accounts) {
    const account = byId.get(choice.id);
    if (!account || choice.choice === 'skip' || choice.choice === '') continue;
    if (choice.choice === 'create') {
      const kind = remoteAccountKind(account);
      try {
        const remoteId = await provider.createAccount(
          conn,
          { name: account.name, number: account.number, ...kind },
          requestIdFor(ctx.orgId, 'account', account.id, 1),
        );
        chosen.push({ id: account.id, remoteId, label: `${account.number} ${account.name}` });
        created += 1;
      } catch (error) {
        if (!isSyncError(error)) throw error;
        if (error.kind !== 'duplicate')
          throw invalid(`QuickBooks did not create ${account.number} ${account.name}: ${error.message}`, {
            accounts: 'Pick an existing account for it.',
          });
        // The number or name is taken there: the same account is matched, anything else waits for a person (SPEC 8.2).
        const outcome = accountClash(
          { number: account.number, name: account.name, type: kind.type },
          await provider.listAccounts(conn),
        );
        if (outcome.kind === 'match')
          chosen.push({
            id: account.id,
            remoteId: outcome.remoteId,
            label: `${account.number} ${account.name}`,
          });
        else clashes.push(outcome.message);
      }
    } else {
      if (!remote.has(choice.choice))
        throw invalid(`Pick a QuickBooks account for ${account.number} ${account.name}.`, {
          accounts: 'Pick one.',
        });
      chosen.push({ id: account.id, remoteId: choice.choice, label: `${account.number} ${account.name}` });
    }
  }
  if (clashes.length > 0)
    throw invalid(clashes.join(' '), {
      accounts: 'Match these to the QuickBooks accounts, or change the numbers.',
    });
  await db.transaction(async (tx) => {
    for (const row of chosen) {
      await saveObject(tx, ctx, {
        localType: 'account',
        localId: row.id,
        remoteType: 'Account',
        remoteId: row.remoteId,
        status: 'synced',
        label: row.label,
        lastError: null,
      });
      await writeExternalRef(tx, ctx, 'account', row.id, row.remoteId);
    }
    for (const choice of input.terms) {
      if (choice.choice === 'create' || choice.choice === '') continue;
      await saveObject(tx, ctx, {
        localType: 'term',
        localId: choice.id,
        remoteType: 'Term',
        remoteId: choice.choice,
        status: 'synced',
      });
      await writeExternalRef(tx, ctx, 'term', choice.id, choice.choice);
    }
    for (const choice of input.parties) {
      if (choice.choice === 'create' || choice.choice === '') continue;
      await saveObject(tx, ctx, {
        localType: choice.kind,
        localId: choice.id,
        remoteType: choice.kind === 'customer' ? 'Customer' : 'Vendor',
        remoteId: choice.choice,
        status: 'synced',
      });
      await writeExternalRef(tx, ctx, choice.kind, choice.id, choice.choice);
    }
    for (const choice of input.openings) {
      if (choice.choice === '') continue;
      // Already in QuickBooks: never sent, only linked to.
      await saveObject(tx, ctx, {
        localType: choice.kind,
        localId: choice.id,
        remoteType: choice.kind === 'invoice' ? 'Invoice' : 'Bill',
        remoteId: choice.choice,
        status: 'skipped',
        pushedHash: null,
        lastError: 'Already in QuickBooks from before the start date.',
      });
    }
    await tx.execute(
      sql`update ledger.sync_connections set start_date = ${input.startDate}::date, tax_mode = ${input.taxMode}, mapped_at = now(), status = case when status = 'paused' then 'paused' else 'connected' end, updated_at = now()
           where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
    );
    await tx.execute(
      sql`delete from ledger.sync_queue where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and doc_date < ${input.startDate}::date`,
    );
    await logActivity(tx, ctx, {
      verb: 'sync.mapped',
      entityType: 'sync',
      after: { accounts: chosen.length, created, startDate: input.startDate, taxMode: input.taxMode },
    });
  });
  const queued = await queueRange(ctx, null);
  return { created, queued };
});

/** Thrown setup errors read as plain words on the wizard. */
export function wizardError(error: unknown): string | null {
  return error instanceof SyncError ? error.message : null;
}
