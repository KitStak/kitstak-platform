/** Ledger's agent endpoint, and the numbers, codes and names people use for Ledger records. */
import { z } from 'zod';
import { AgentApi } from './agent-api.js';
import { codedOf } from './pulse-values.js';
import { Refusal } from './write-run.js';

export interface LedgerAccount {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly type: string;
  readonly subtype: string;
  readonly systemKey: string | null;
  readonly parentNumber: string | null;
  readonly description: string | null;
  readonly version: number;
}

export interface LedgerItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly unitLabel: string | null;
  readonly defaultPrice: string | null;
  readonly accountLabel: string;
  readonly taxRateId: string | null;
  readonly taxRateName: string | null;
  readonly version: number;
}

export interface LedgerTaxRate {
  readonly id: string;
  readonly name: string;
  readonly rateMillionths: number;
  readonly accountLabel: string;
  readonly agency: string | null;
  readonly inUse: boolean;
  readonly version: number;
}

export interface LedgerTerms {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly days: number | null;
  readonly dayOfMonth: number | null;
  readonly isDefault: boolean;
  readonly version: number;
}

export interface LedgerAddress {
  readonly line1?: string;
  readonly city?: string;
  readonly region?: string;
  readonly postalCode?: string;
  readonly country?: string;
}

export interface LedgerCustomer {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: string;
  readonly phone: string | null;
  readonly billingContactName: string | null;
  readonly billingEmails: readonly string[];
  readonly billingAddress: LedgerAddress | null;
  readonly termsName: string | null;
  readonly defaultTaxRateId: string | null;
  readonly taxRateName: string | null;
  readonly taxExempt: boolean;
  readonly exemptionNote: string | null;
  readonly remindersEnabled: boolean;
  readonly notes: string | null;
  readonly hasProfile: boolean;
  readonly version: number;
}

export interface LedgerVendor {
  readonly id: string;
  readonly name: string;
  readonly kinds: readonly string[];
  readonly ledgerKinds: readonly string[];
  readonly email: string | null;
  readonly phone: string | null;
  readonly address: LedgerAddress | null;
  readonly notes: string | null;
  readonly termsName: string | null;
  readonly defaultAccountLabel: string | null;
  readonly tracks1099: boolean;
  readonly w9OnFile: boolean;
  readonly version: number;
}

export class LedgerApi extends AgentApi {
  constructor(baseUrl: string, token: string, fetcher?: typeof fetch) {
    super('KitStak Ledger', baseUrl, token, fetcher);
  }
}

/** Records looked up by one tool call: each list is read once, and only when something names it. */
export class LedgerLookup {
  private readonly lists = new Map<string, Promise<unknown>>();

  constructor(private readonly api: LedgerApi) {}

  private list<T>(action: string): Promise<readonly T[]> {
    let found = this.lists.get(action);
    if (!found) {
      found = this.api.read<readonly T[]>(action);
      this.lists.set(action, found);
    }
    return found as Promise<readonly T[]>;
  }

  accounts = () => this.list<LedgerAccount>('accounts.list');
  items = () => this.list<LedgerItem>('items.list');
  taxRates = () => this.list<LedgerTaxRate>('tax_rates.list');
  terms = () => this.list<LedgerTerms>('terms.list');
  customers = () => this.list<LedgerCustomer>('customers.list');
  vendors = () => this.list<LedgerVendor>('vendors.list');

  async account(wanted: string): Promise<LedgerAccount> {
    return codedOf(
      'account',
      (await this.accounts()).map((account) => ({ ...account, code: account.number })),
      wanted,
    );
  }
  async item(wanted: string): Promise<LedgerItem> {
    return codedOf('item', await this.items(), wanted);
  }
  async taxRate(wanted: string): Promise<LedgerTaxRate> {
    return codedOf(
      'tax rate',
      (await this.taxRates()).map((rate) => ({ ...rate, code: null })),
      wanted,
    );
  }
  async termsOf(wanted: string): Promise<LedgerTerms> {
    return codedOf(
      'terms',
      (await this.terms()).map((terms) => ({ ...terms, code: null })),
      wanted,
    );
  }
  async customer(wanted: string): Promise<LedgerCustomer> {
    return codedOf('customer', await this.customers(), wanted);
  }
  async vendor(wanted: string): Promise<LedgerVendor> {
    return codedOf(
      'vendor',
      (await this.vendors()).map((vendor) => ({ ...vendor, code: null })),
      wanted,
    );
  }

  /** `undefined` stays out of the request; `null` clears. */
  async idOf(
    kind: 'account' | 'taxRate' | 'termsOf',
    wanted: string | null | undefined,
  ): Promise<string | null | undefined> {
    return wanted === undefined || wanted === null ? wanted : (await this[kind](wanted)).id;
  }
}

/* ---------------------------------------------------------------- values */

export const addressArg = z
  .object({
    line1: z.string().max(200).optional(),
    city: z.string().max(120).optional(),
    state: z.string().max(120).optional(),
    postal_code: z.string().max(40).optional(),
    country: z.string().max(80).optional(),
  })
  .nullable()
  .optional()
  .describe('The whole address: what is not given is left empty. Null clears it.');
type AddressArg = z.infer<typeof addressArg>;

export function addressOf(value: AddressArg): LedgerAddress | null | undefined {
  if (value === undefined || value === null) return value;
  const { state, postal_code, ...rest } = value;
  return {
    ...rest,
    ...(state !== undefined && { region: state }),
    ...(postal_code !== undefined && { postalCode: postal_code }),
  };
}

/** Cents as text from Ledger, in dollars, exactly. */
export function dollarsText(cents: string): string {
  const negative = cents.startsWith('-');
  const digits = cents.replace('-', '').padStart(3, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** A quantity or a unit price: digits with up to 4 decimals, as exact text. A minus takes money off. */
const DECIMAL_RE = /^-?\d{1,9}(?:\.\d{1,4})?$/;
const QUANTITY_RE = /^-?\d{1,9}(?:\.\d{1,3})?$/;
export function decimalText(value: string | number, what: string): string {
  const text = (typeof value === 'number' ? String(value) : value.trim())
    .replace(/^(-?)\$/, '$1')
    .replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1');
  // Ledger keeps a quantity to 3 decimals and a price to 4.
  const quantity = what === 'quantity';
  if (!(quantity ? QUANTITY_RE : DECIMAL_RE).test(text))
    throw new Refusal(`Give the ${what} as a number with up to ${quantity ? 3 : 4} decimals, like 1.25.`);
  return text;
}

/** 8.25 or "8.25%" as the text Ledger takes. */
export function percentText(value: string | number): string {
  const text = (typeof value === 'number' ? String(value) : value.trim()).replace(/%$/, '').trim();
  if (!/^\d{1,2}(?:\.\d{1,4})?$/.test(text))
    throw new Refusal('Give the rate as a percent with up to 4 decimals, like 8.25.');
  return text;
}

export const ratePercent = (millionths: number): number => millionths / 10_000;
