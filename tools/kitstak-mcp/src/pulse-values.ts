/** Codes and names to ids, and dollars, hours and percents as Pulse stores them, for the Pulse tools. */
import { z } from 'zod';
import type { Coded, ItemInfo, JobInfo, PulseApi } from './pulse-api.js';
import { centsOf, optional, priceOf } from './projects-values.js';
import { Refusal } from './write-run.js';

export const dayArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
export const moneyArg = z.union([z.string(), z.number()]).describe('Dollars, like 1250.50.');
export const priceArg = z.union([z.string(), z.number()]).describe('Dollars, up to 4 decimals.');
export const amountArg = z.union([z.string(), z.number()]);
export const jobArg = z.string().trim().min(1).max(60).describe('Job number.');
export const namedArg = (what: string) => z.string().trim().min(1).max(200).describe(`${what} code or name.`);

const same = (a: string | null, b: string) => a !== null && a.trim().toLowerCase() === b.trim().toLowerCase();

/** The one record with this id, code or name. A code wins over a name. */
export function codedOf<T extends Coded>(what: string, list: readonly T[], wanted: string): T {
  const exact = list.find((entry) => entry.id === wanted) ?? list.find((entry) => same(entry.code, wanted));
  if (exact) return exact;
  const matches = list.filter((entry) => same(entry.name, wanted));
  if (matches.length === 1) return matches[0]!;
  const shown = list.slice(0, 50).map((entry) => entry.code ?? entry.name);
  throw new Refusal(
    matches.length === 0
      ? `No ${what} "${wanted}". There is: ${shown.join(', ') || 'none yet'}.`
      : `More than one ${what} is called "${wanted}". Use its code: ${matches.map((entry) => entry.code ?? entry.id).join(', ')}.`,
  );
}

/** Whole cents, as the number Pulse takes. */
export const centsNumber = (value: string | number, what?: string): number => Number(centsOf(value, what));
export const centsOrNull = (value: string | number | null | undefined, what?: string) =>
  optional(value, (amount) => centsNumber(amount, what));
export const priceOrNull = (value: string | number | null | undefined) => optional(value, priceOf);

/** 25 or "12.5%" as basis points. */
const PERCENT_RE = /^(-?)(\d{1,5})(?:\.(\d{1,2}))?%?$/;

export function basisPointsOf(value: string | number): number {
  const match = PERCENT_RE.exec(typeof value === 'number' ? String(value) : value.trim());
  if (!match) throw new Refusal('Give the percent as a number, like 12.5.');
  const points = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
  return match[1] && points !== 0 ? -points : points;
}

/** A count, hours or people: digits with up to 3 decimals. Pulse checks the decimals each field allows. */
const NUMBER_RE = /^(?:\d{1,8}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,3})?$/;

export function numberText(value: string | number): string {
  const text = typeof value === 'number' ? String(value) : value.trim();
  if (!NUMBER_RE.test(text)) throw new Refusal('Give a number of 0 or more with up to 3 decimals, like 7.5.');
  return text.replace(/,/g, '');
}
export const numberOrNull = (value: string | number | null | undefined) => optional(value, numberText);
export const numberMaybe = (value: string | number | undefined): string | undefined =>
  value === undefined ? undefined : numberText(value);

/** Records looked up by one tool call: each list is read once, and only when something names it. */
export class PulseLookup {
  private readonly lists = new Map<string, Promise<readonly Coded[]>>();
  private readonly jobs = new Map<string, Promise<JobInfo>>();

  constructor(private readonly api: PulseApi) {}

  private list<T extends Coded>(action: string, input: unknown = {}): Promise<readonly T[]> {
    const key = `${action} ${JSON.stringify(input)}`;
    let found = this.lists.get(key);
    if (!found) {
      found = this.api.read<readonly Coded[]>(action, input);
      this.lists.set(key, found);
    }
    return found as Promise<readonly T[]>;
  }

  async site(wanted: string): Promise<Coded> {
    return codedOf('site', await this.list('sites.list'), wanted);
  }
  async client(wanted: string): Promise<Coded> {
    return codedOf('client', await this.list('clients.list', { includeInactive: true }), wanted);
  }
  async jobType(wanted: string): Promise<Coded> {
    return codedOf('job type', await this.list('job_types.list', { includeArchived: true }), wanted);
  }
  async laborClass(wanted: string): Promise<Coded> {
    return codedOf('labor class', await this.list('labor_classes.list', { includeArchived: true }), wanted);
  }
  async service(wanted: string): Promise<Coded> {
    return codedOf('service', await this.list('services.list', { includeInactive: true }), wanted);
  }
  async item(sku: string): Promise<ItemInfo> {
    const found = await this.api.read<readonly ItemInfo[]>('items.list', { q: sku });
    const match = found.find((item) => same(item.sku, sku) || item.id === sku);
    if (!match) throw new Refusal(`No item "${sku}".`);
    return match;
  }
  job(number: string): Promise<JobInfo> {
    const key = number.trim().toLowerCase();
    let found = this.jobs.get(key);
    if (!found) {
      found = this.api.job(number);
      this.jobs.set(key, found);
    }
    return found;
  }

  /** `undefined` stays out of the request; `null` clears. */
  async idOf(
    kind: 'site' | 'client' | 'jobType' | 'laborClass' | 'service',
    wanted: string | null | undefined,
  ): Promise<string | null | undefined> {
    return wanted === undefined || wanted === null ? wanted : (await this[kind](wanted)).id;
  }
  async jobId(number: string | undefined): Promise<string | undefined> {
    return number === undefined ? undefined : (await this.job(number)).id;
  }
}

/** Leaves out what was not given, so a list answer stays short. */
export function brief(values: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== null && value !== undefined && value !== ''),
  );
}

export const dollars = (cents: number | null | undefined): number | null =>
  cents === null || cents === undefined ? null : cents / 100;
