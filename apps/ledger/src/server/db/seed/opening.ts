/**
 * Seed step 3 (docs/ledger/SPEC.md 11): the opening date 120 days ago and the opening balances,
 * brought in through the same import a shop uses when it moves from QuickBooks (7.2). Equipment
 * and its depreciation to date against the owner's equity, so the bank and card statements of
 * step 7 still reconcile from zero. The opening stays open (not finished): the close of step 8
 * closes the old months in order, as a shop does.
 */
import { addDays } from '@/lib/dates';
import { checkDocImport, commitImport } from '@/server/domain/doc-import';
import { getOpening, setOpeningDate } from '@/server/domain/opening';
import { orgToday } from '@/server/domain/invoices';
import type { DomainContext } from '@/server/domain/_shared';

const OPENING_DAYS_AGO = 120;

export interface SeedOpening {
  readonly openingDate: string;
  readonly balances: number;
  readonly checks: Readonly<Record<string, boolean>>;
}

export async function seedOpening(owner: DomainContext): Promise<SeedOpening> {
  const openingDate = addDays(await orgToday(owner), -OPENING_DAYS_AGO);
  await setOpeningDate(owner, openingDate);
  const text = [
    'Account,Debit,Credit,As of',
    `1500 Equipment,48000.00,,${openingDate}`,
    `1510 Equipment depreciation to date,,6000.00,${openingDate}`,
    `3000 Owner's equity,,42000.00,${openingDate}`,
  ].join('\n');
  const check = await checkDocImport(owner, {
    stream: 'opening_balances',
    fileName: 'Trial Balance.csv',
    text: `${text}\n`,
  });
  if (check.counts.create > 0) await commitImport(owner, check.batchId, { skipBadRows: false });
  const state = await getOpening(owner);
  return {
    openingDate,
    balances: check.counts.create + check.counts.unchanged,
    checks: {
      openingDated: state.openingDate === openingDate,
      balancesPosted: state.balancesPosted,
      fileClean: check.counts.error === 0,
    },
  };
}
