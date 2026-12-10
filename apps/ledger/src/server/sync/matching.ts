/**
 * The mapping wizard's suggestions (docs/ledger/SPEC.md 8.2), pure:
 *   - accounts by number, then by name, then by the system role (Accounts Receivable, Undeposited
 *     Funds and the like), else "Create it in QuickBooks";
 *   - customers and vendors by name, then by email, else made on first send;
 *   - QuickBooks wants one display name across customers, vendors and employees, so a vendor whose
 *     name equals a customer's is sent as "Name (vendor)".
 * And what Ledger does when QuickBooks refuses to make a setup record because its number or name is
 * already used there (`accountClash`, `partyClash`): match only the same record (same number, name
 * and kind), otherwise stop with the fix in plain words. Never an account of another type.
 */
import type { RemoteAccount, RemoteParty } from './types';

export interface LocalAccount {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly type: string;
  readonly subtype: string;
  readonly systemKey: string | null;
}

export type AccountSuggestion =
  | { readonly kind: 'match'; readonly remoteId: string; readonly by: 'number' | 'name' | 'role' }
  | { readonly kind: 'create' };

const norm = (text: string | null | undefined): string =>
  (text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** The QuickBooks account type and detail a Ledger system account lines up with. */
const ROLE: Readonly<Record<string, { readonly type: string; readonly subtype?: string }>> = {
  ar: { type: 'Accounts Receivable' },
  customer_credit: { type: 'Accounts Receivable' },
  ap: { type: 'Accounts Payable' },
  undeposited: { type: 'Other Current Asset', subtype: 'UndepositedFunds' },
  retained_earnings: { type: 'Equity', subtype: 'RetainedEarnings' },
  opening_equity: { type: 'Equity', subtype: 'OpeningBalanceEquity' },
};

export function suggestAccount(local: LocalAccount, remote: readonly RemoteAccount[]): AccountSuggestion {
  const live = remote.filter((row) => row.active);
  const role = local.systemKey ? ROLE[local.systemKey] : undefined;
  // Customer credits and receivables both live in Accounts Receivable in QuickBooks.
  if (
    role &&
    (local.systemKey === 'ar' ||
      local.systemKey === 'customer_credit' ||
      local.systemKey === 'ap' ||
      local.systemKey === 'undeposited')
  ) {
    const byRole = live.find(
      (row) => row.type === role.type && (!role.subtype || row.subtype === role.subtype),
    );
    if (byRole) return { kind: 'match', remoteId: byRole.id, by: 'role' };
  }
  const byNumber = live.find(
    (row) => row.number !== null && row.number.trim() !== '' && row.number.trim() === local.number.trim(),
  );
  if (byNumber) return { kind: 'match', remoteId: byNumber.id, by: 'number' };
  const byName = live.find((row) => norm(row.name) === norm(local.name));
  if (byName) return { kind: 'match', remoteId: byName.id, by: 'name' };
  if (role) {
    const byRole = live.find(
      (row) => row.type === role.type && (!role.subtype || row.subtype === role.subtype),
    );
    if (byRole) return { kind: 'match', remoteId: byRole.id, by: 'role' };
  }
  return { kind: 'create' };
}

/** The QuickBooks account type and detail to create for a Ledger account. */
export function remoteAccountKind(local: Pick<LocalAccount, 'type' | 'subtype'>): {
  readonly type: string;
  readonly subtype: string;
} {
  const sub = local.subtype;
  switch (local.type) {
    case 'asset':
      if (sub === 'bank') return { type: 'Bank', subtype: 'Checking' };
      if (sub === 'receivable') return { type: 'Accounts Receivable', subtype: 'AccountsReceivable' };
      if (sub === 'undeposited') return { type: 'Other Current Asset', subtype: 'UndepositedFunds' };
      if (sub === 'fixed') return { type: 'Fixed Asset', subtype: 'MachineryAndEquipment' };
      return { type: 'Other Current Asset', subtype: 'OtherCurrentAssets' };
    case 'liability':
      if (sub === 'card') return { type: 'Credit Card', subtype: 'CreditCard' };
      if (sub === 'payable') return { type: 'Accounts Payable', subtype: 'AccountsPayable' };
      if (sub === 'sales_tax') return { type: 'Other Current Liability', subtype: 'SalesTaxPayable' };
      if (sub === 'payroll') return { type: 'Other Current Liability', subtype: 'PayrollClearing' };
      if (sub === 'long_term') return { type: 'Long Term Liability', subtype: 'NotesPayable' };
      return { type: 'Other Current Liability', subtype: 'OtherCurrentLiabilities' };
    case 'equity':
      return { type: 'Equity', subtype: 'OwnersEquity' };
    case 'revenue':
      return { type: 'Income', subtype: 'ServiceFeeIncome' };
    default:
      if (sub === 'cost_of_service') return { type: 'Cost of Goods Sold', subtype: 'SuppliesMaterialsCogs' };
      return { type: 'Expense', subtype: 'OtherMiscellaneousServiceCost' };
  }
}

export interface LocalParty {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
}

export type PartySuggestion =
  | { readonly kind: 'match'; readonly remoteId: string; readonly by: 'name' | 'email' }
  | { readonly kind: 'create' };

export function suggestParty(
  local: LocalParty,
  remote: readonly RemoteParty[],
  displayName = local.name,
): PartySuggestion {
  const live = remote.filter((row) => row.active);
  const byName =
    live.find((row) => norm(row.name) === norm(displayName)) ??
    live.find((row) => norm(row.name) === norm(local.name));
  if (byName) return { kind: 'match', remoteId: byName.id, by: 'name' };
  const email = norm(local.email);
  if (email !== '') {
    const byEmail = live.find((row) => norm(row.email) === email);
    if (byEmail) return { kind: 'match', remoteId: byEmail.id, by: 'email' };
  }
  return { kind: 'create' };
}

/** "Name (vendor)" when a customer already uses the name (QuickBooks display names are unique). */
export function vendorDisplayName(vendorName: string, customerNames: Iterable<string>): string {
  const taken = new Set([...customerNames].map(norm));
  return taken.has(norm(vendorName)) ? `${vendorName.trim()} (vendor)` : vendorName.trim();
}

/** What to do when QuickBooks says the number or name of an account Ledger is creating is taken. */
export type ClashOutcome =
  | { readonly kind: 'match'; readonly remoteId: string; readonly by: 'number' | 'name' }
  | { readonly kind: 'park'; readonly message: string };

export interface NewAccount {
  /** Ledger's number, or "" for an account Ledger names but does not number (Sales tax clearing). */
  readonly number: string;
  readonly name: string;
  /** The QuickBooks AccountType it would be created with. */
  readonly type: string;
}

const article = (type: string): string => `${/^[aeiou]/i.test(type) ? 'an' : 'a'} ${type}`;

/**
 * The account QuickBooks already has with this number (else this name) is matched only when it is
 * the same account: same name, same AccountType, active, and no other number. That is the wizard's
 * own number then name rule (SPEC 8.2), and it is what an earlier save that stopped half way left
 * there. Anything else parks with the fix, because the totals check (8.6) would mix two accounts.
 */
export function accountClash(local: NewAccount, remote: readonly RemoteAccount[]): ClashOutcome {
  const number = local.number.trim();
  const numberOf = (row: RemoteAccount) => (row.number ?? '').trim();
  const byNumber = number === '' ? undefined : remote.find((row) => numberOf(row) === number);
  const byName = remote.find((row) => norm(row.name) === norm(local.name));
  const hit = byNumber ?? byName;
  const label = number === '' ? local.name : `${number} ${local.name}`;
  if (!hit)
    return {
      kind: 'park',
      message: `QuickBooks says the number or name of ${label} is already used there, but Ledger could not find which account. Check the chart of accounts in QuickBooks, then save again.`,
    };
  const sameName = norm(hit.name) === norm(local.name);
  const sameType = hit.type === local.type;
  const numberFits = numberOf(hit) === '' || numberOf(hit) === number;
  if (hit.active && sameName && sameType && numberFits)
    return { kind: 'match', remoteId: hit.id, by: hit === byNumber ? 'number' : 'name' };
  const what = hit === byNumber ? `account ${number} named ${hit.name}` : `an account named ${hit.name}`;
  if (!sameType)
    return {
      kind: 'park',
      message: `QuickBooks already has ${what}, and it is ${article(hit.type)} account, not ${article(local.type)} account. Change the ${hit === byNumber ? 'number' : 'name'} of one of them, in QuickBooks or in Ledger's chart of accounts, then save again.`,
    };
  if (!hit.active)
    return {
      kind: 'park',
      message: `QuickBooks already has ${what}, and it is inactive there. Make it active in QuickBooks and map Ledger's ${local.name} to it in Settings, Accounting, or change the ${hit === byNumber ? 'number' : 'name'} in QuickBooks.`,
    };
  return {
    kind: 'park',
    message: `QuickBooks already has ${what}. Map Ledger's ${local.name} to it in Settings, Accounting, or change the ${hit === byNumber ? 'number' : 'name'} in QuickBooks.`,
  };
}

/**
 * A customer or vendor QuickBooks will not make because the display name is taken. One of the same
 * kind with that exact name, active, is the match SPEC 8.2 makes by name; a name held by the other
 * kind (or an employee, which Ledger cannot see) parks with the fix.
 */
export function partyClash(
  kind: 'customer' | 'vendor',
  displayName: string,
  sameKind: readonly RemoteParty[],
): ClashOutcome {
  const hit = sameKind.find((row) => row.active && norm(row.name) === norm(displayName));
  if (hit) return { kind: 'match', remoteId: hit.id, by: 'name' };
  return {
    kind: 'park',
    message: `QuickBooks already uses the name ${displayName} for another customer, vendor or employee, so it cannot add this ${kind}. Match ${displayName} in Settings, Accounting, or rename one of them in QuickBooks, then send it again.`,
  };
}
