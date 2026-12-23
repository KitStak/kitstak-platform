/**
 * Bring in a bank or card statement (docs/ledger/SPEC.md 4.9, 5.6, 7.1 "Bank lines"): CSV, OFX or
 * QFX. First a check (what is in the file, what is new, what Ledger already has, any row it cannot
 * read), then the import. Each line's dedupe key is the bank's own id when the file has one, else a
 * hash of the account, date, amount, description and how many identical lines came before it in
 * the file, unique per account in the database: the same file twice adds nothing. Bringing in a
 * statement never posts anything; it only adds lines to match.
 */
import 'server-only';
import { cutText } from '@kitstak/contracts/cut-text';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { invalid } from '@/server/errors';
import { parseStatement, statementPreset, type ParsedStatement } from '@/lib/bank-statement';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import { bankAccountHead, ensureBankAccounts, type BankAccountHead } from './bank-core';
import { asDomainError } from './posting';
import { actorUserId, type DomainContext } from './_shared';

export interface StatementInput {
  readonly bankAccountId: string;
  readonly fileName: string;
  readonly text: string;
  /** Columns a person picked by hand: header as written to column key (`null` = ignore). */
  readonly columns?: readonly { readonly header: string; readonly column: string | null }[];
}

export interface StatementCheck {
  readonly format: 'csv' | 'ofx';
  readonly fatal: string | null;
  readonly lineCount: number;
  readonly newCount: number;
  readonly duplicateCount: number;
  readonly problems: readonly { readonly row: number | null; readonly message: string }[];
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly endBalanceCents: string | null;
  readonly moneyInCents: string;
  readonly moneyOutCents: string;
  readonly columns: readonly { readonly header: string; readonly column: string | null }[];
  /** The first lines, for the person to see they were read right. */
  readonly sample: readonly {
    readonly postedOn: string;
    readonly description: string;
    readonly amountCents: string;
    readonly isNew: boolean;
  }[];
  /** A plain warning to show beside the check (another account's number, a card file on a bank). */
  readonly warnings: readonly string[];
}

export interface StatementResult extends StatementCheck {
  readonly importId: string;
}

/** The dedupe key of a line: the bank's id, else a hash of the account and the line's basis. */
export function dedupeKey(bankAccountId: string, basis: string): string {
  if (basis.startsWith('fitid|')) return `fitid:${basis.slice('fitid|'.length).slice(0, 200)}`;
  return `h:${createHash('sha256').update(`${bankAccountId}|${basis}`).digest('hex')}`;
}

function read(input: StatementInput): ParsedStatement {
  if (input.text.trim() === '')
    throw invalid('This file is empty. Download the statement again from your bank.');
  return parseStatement(
    input.text,
    input.columns && input.columns.length > 0 ? statementPreset(input.columns) : undefined,
  );
}

async function settingsCurrency(ctx: DomainContext): Promise<string> {
  const result = await db.execute<{ currency: string }>(
    sql`select currency from ledger.settings where org_id = ${ctx.orgId}::uuid`,
  );
  if (!result.rows[0]?.currency) throw invalid('Complete Ledger setup before importing.');
  return result.rows[0].currency;
}

async function existingKeys(
  account: BankAccountHead,
  ctx: DomainContext,
  keys: readonly string[],
): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const found = new Set<string>();
  for (let i = 0; i < keys.length; i += 1000) {
    const chunk = keys.slice(i, i + 1000);
    const result = await db.execute<{ dedupe_key: string }>(
      sql`select dedupe_key from ledger.bank_lines where org_id = ${ctx.orgId}::uuid and bank_account_id = ${account.id}::uuid and dedupe_key in (select jsonb_array_elements_text(${JSON.stringify(chunk)}::jsonb))`,
    );
    for (const row of result.rows) found.add(row.dedupe_key);
  }
  return found;
}

async function check(
  ctx: DomainContext,
  account: BankAccountHead,
  parsed: ParsedStatement,
): Promise<StatementCheck & { readonly keys: readonly string[]; readonly fresh: ReadonlySet<string> }> {
  const keys = parsed.lines.map((line) => dedupeKey(account.id, line.dedupeBasis));
  const have = await existingKeys(account, ctx, keys);
  const warnings: string[] = [];
  const currency = await settingsCurrency(ctx);
  if (parsed.currency && parsed.currency !== currency)
    throw invalid(
      `This statement is in ${parsed.currency}. Ledger keeps this workspace in ${currency}, so it cannot bring it in.`,
    );
  if (parsed.accountLast4 && account.last4 && parsed.accountLast4 !== account.last4)
    warnings.push(
      `This file is for an account ending ${parsed.accountLast4}, and ${account.name} ends ${account.last4}. Check you picked the right account.`,
    );
  const outsideOpening = account.openingDate
    ? parsed.lines.filter((line) => line.postedOn <= account.openingDate!).length
    : 0;
  if (outsideOpening > 0)
    warnings.push(
      `${outsideOpening} ${outsideOpening === 1 ? 'line is' : 'lines are'} dated on or before ${formatIsoDate(account.openingDate)}, the starting balance date of this account. They come in, but they do not count toward a reconciliation.`,
    );
  const fresh = new Set(keys.filter((key) => !have.has(key)));
  return {
    keys,
    fresh,
    format: parsed.format,
    fatal: parsed.fatal,
    lineCount: parsed.lines.length,
    newCount: fresh.size,
    duplicateCount: parsed.lines.length - fresh.size,
    problems: parsed.problems.slice(0, 50),
    startDate: parsed.startDate,
    endDate:
      parsed.endDate ??
      parsed.lines
        .map((line) => line.postedOn)
        .sort()
        .at(-1) ??
      null,
    endBalanceCents: parsed.endBalanceCents === null ? null : parsed.endBalanceCents.toString(),
    moneyInCents: parsed.moneyInCents.toString(),
    moneyOutCents: parsed.moneyOutCents.toString(),
    columns: parsed.columns,
    sample: parsed.lines.slice(0, 8).map((line, index) => ({
      postedOn: line.postedOn,
      description: line.description,
      amountCents: line.amountCents.toString(),
      isNew: fresh.has(keys[index]!),
    })),
    warnings,
  };
}

/** The check without the working keys, as the person sees it. */
function publicCheck(
  checked: StatementCheck & { readonly keys: readonly string[]; readonly fresh: ReadonlySet<string> },
): StatementCheck {
  const out: Record<string, unknown> = { ...checked };
  delete out.keys;
  delete out.fresh;
  return out as unknown as StatementCheck;
}

/** Reads a statement and says what would come in. Changes nothing. */
export const checkStatement = scoped(async function checkStatement(
  ctx: DomainContext,
  input: StatementInput,
): Promise<StatementCheck> {
  await requireRight(ctx, 'bank:reconcile');
  await ensureBankAccounts(db, ctx);
  const account = await bankAccountHead(db, ctx, input.bankAccountId);
  if (account.archived) throw invalid('That account is archived. Pick another one.');
  return publicCheck(await check(ctx, account, read(input)));
});

/** Brings the new lines of a statement in. Lines Ledger already has are skipped. */
export const importStatement = scoped(async function importStatement(
  ctx: DomainContext,
  input: StatementInput,
  options: { readonly isSample?: boolean } = {},
): Promise<StatementResult> {
  await requireRight(ctx, 'bank:reconcile');
  await ensureBankAccounts(db, ctx);
  const account = await bankAccountHead(db, ctx, input.bankAccountId);
  if (account.archived) throw invalid('That account is archived. Pick another one.');
  const parsed = read(input);
  const checked = await check(ctx, account, parsed);
  if (checked.fatal) throw invalid(checked.fatal);
  const fileHash = createHash('sha256').update(input.text).digest('hex');
  try {
    return await db.transaction(async (tx) => {
      const made = await tx.execute<{ id: string }>(
        sql`insert into ledger.bank_imports (org_id, bank_account_id, file_name, file_hash, format, line_count, new_count, duplicate_count, statement_end_date, statement_end_balance_cents, is_sample, created_by)
            values (${ctx.orgId}::uuid, ${account.id}::uuid, ${input.fileName.slice(0, 200) || 'statement'}, ${fileHash}, ${parsed.format}, ${parsed.lines.length}, 0, 0,
                    ${parsed.endBalanceCents === null ? null : checked.endDate}::date, ${parsed.endBalanceCents === null ? null : parsed.endBalanceCents.toString()}::bigint,
                    ${options.isSample ?? false}, ${actorUserId(ctx)}::uuid)
            returning id`,
      );
      const importId = made.rows[0]!.id;
      let added = 0;
      for (let i = 0; i < parsed.lines.length; i += 500) {
        const chunk = parsed.lines.slice(i, i + 500);
        const values = chunk.map(
          (line, j) =>
            sql`(${ctx.orgId}::uuid, ${account.id}::uuid, ${importId}::uuid, ${line.postedOn}::date, ${line.amountCents.toString()}::bigint, ${line.description}, ${line.checkNumber?.slice(0, 40) ?? null}, ${line.fitid?.slice(0, 200) ?? null}, ${checked.keys[i + j]!})`,
        );
        const inserted = await tx.execute<{ id: string }>(
          sql`insert into ledger.bank_lines (org_id, bank_account_id, import_id, posted_on, amount_cents, description, check_number, fitid, dedupe_key)
              values ${sql.join(values, sql`, `)}
              on conflict (org_id, bank_account_id, dedupe_key) do nothing
              returning id`,
        );
        added += inserted.rows.length;
      }
      await tx.execute(
        sql`update ledger.bank_imports set new_count = ${added}, duplicate_count = ${parsed.lines.length - added} where id = ${importId}::uuid`,
      );
      await logActivity(tx, ctx, {
        verb: 'bank.imported',
        entityType: 'bank_import',
        entityId: importId,
        after: {
          account: account.name,
          file: cutText(input.fileName, 200),
          lines: parsed.lines.length,
          added,
          alreadyIn: parsed.lines.length - added,
          endBalance: parsed.endBalanceCents === null ? null : formatCents(parsed.endBalanceCents),
        },
      });
      return {
        ...publicCheck(checked),
        importId,
        newCount: added,
        duplicateCount: parsed.lines.length - added,
      };
    });
  } catch (error) {
    throw asDomainError(error);
  }
});
