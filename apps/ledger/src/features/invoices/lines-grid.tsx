'use client';
/**
 * The lines grid of the invoice, credit note and recurring editors (SPEC 4.5.4, 6): item,
 * description, quantity, price, tax rate, and the income account under "Show accounts". Amounts
 * and tax are worked out as you type with the same math the server stamps (`invoice-math.ts`).
 */
import { Plus, Trash2 } from 'lucide-react';
import { Button, GridSelect, IconButton, Input } from '@/components/ui';
import { documentTotals, ratePercent, stampLine, taxByRate } from '@/lib/calc/invoice-math';
import { formatCents } from '@/lib/money';
import type { InvoiceEditorLists } from '@/server/domain/invoice-reads';

export interface EditorLine {
  readonly key: string;
  readonly itemId: string | null;
  readonly description: string;
  readonly quantity: string;
  readonly unitPrice: string;
  readonly accountId: string | null;
  readonly taxRateId: string | null;
}

const NONE = '__none__';
const NUMBER_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

let counter = 0;
export const newLineKey = (): string => `line-${Date.now()}-${(counter += 1)}`;

export function blankLine(taxRateId: string | null = null): EditorLine {
  return { key: newLineKey(), itemId: null, description: '', quantity: '1', unitPrice: '0', accountId: null, taxRateId };
}

/** The stamped amount and tax of one line, or null while the numbers are not numbers yet. */
export function lineMath(line: EditorLine, lists: InvoiceEditorLists): { amountCents: bigint; taxCents: bigint } | null {
  if (!NUMBER_RE.test(line.quantity.trim()) || !NUMBER_RE.test(line.unitPrice.trim())) return null;
  const rate = line.taxRateId ? lists.rates.find((row) => row.id === line.taxRateId) : undefined;
  try {
    return stampLine({ quantity: line.quantity, unitPrice: line.unitPrice, rateMillionths: rate ? rate.rateMillionths : null });
  } catch {
    return null;
  }
}

export function EditorTotals({ lines, lists }: { readonly lines: readonly EditorLine[]; readonly lists: InvoiceEditorLists }) {
  const stamped = lines.map((line) => ({ line, math: lineMath(line, lists) }));
  const ok = stamped.filter((entry): entry is { line: EditorLine; math: { amountCents: bigint; taxCents: bigint } } => entry.math !== null);
  const totals = documentTotals(ok.map((entry) => entry.math));
  const rates = taxByRate(
    ok.map((entry) => {
      const rate = lists.rates.find((row) => row.id === entry.line.taxRateId);
      return { ...entry.math, taxRateId: rate?.id ?? null, taxRateName: rate?.name ?? null, rateMillionths: rate?.rateMillionths ?? null };
    }),
  );
  return (
    <dl className="ml-auto grid w-full max-w-sm grid-cols-[1fr_auto] gap-x-6 gap-y-1.5 text-sm" data-testid="editor-totals">
      <dt className="text-fg-secondary">Subtotal</dt>
      <dd className="text-right tabular-nums" data-testid="subtotal">
        {formatCents(totals.subtotalCents)}
      </dd>
      {rates.map((rate) => (
        <div key={rate.taxRateId} className="contents">
          <dt className="text-fg-secondary">
            {rate.name} on {formatCents(rate.baseCents)}
          </dt>
          <dd className="text-right tabular-nums">{formatCents(rate.taxCents)}</dd>
        </div>
      ))}
      <dt className="border-t border-border-subtle pt-1.5 font-semibold text-fg">Total</dt>
      <dd className="border-t border-border-subtle pt-1.5 text-right font-semibold tabular-nums" data-testid="total">
        {formatCents(totals.totalCents)}
      </dd>
    </dl>
  );
}

export interface LinesGridProps {
  readonly lines: readonly EditorLine[];
  readonly lists: InvoiceEditorLists;
  readonly onChange: (lines: EditorLine[]) => void;
  readonly showAccounts: boolean;
  /** The customer is tax exempt: new lines and picked items get no tax rate. */
  readonly taxExempt: boolean;
  /** The rate a line without an item starts with (the customer's default). */
  readonly defaultRateId: string | null;
  readonly errors?: Readonly<Record<string, string>>;
}

export function LinesGrid({ lines, lists, onChange, showAccounts, taxExempt, defaultRateId, errors = {} }: LinesGridProps) {
  const set = (index: number, patch: Partial<EditorLine>) => onChange(lines.map((line, at) => (at === index ? { ...line, ...patch } : line)));
  const pickItem = (index: number, itemId: string | null) => {
    const item = lists.items.find((row) => row.id === itemId);
    if (!item) return set(index, { itemId: null });
    set(index, {
      itemId: item.id,
      description: item.name,
      unitPrice: item.defaultPrice ?? '0',
      accountId: item.accountId,
      taxRateId: taxExempt ? null : (item.taxRateId ?? null),
    });
  };
  const itemOptions = [{ value: NONE, label: 'No item' }, ...lists.items.map((item) => ({ value: item.id, label: `${item.code} ${item.name}` }))];
  const rateOptions = [{ value: NONE, label: 'No tax' }, ...lists.rates.map((rate) => ({ value: rate.id, label: `${rate.name} (${ratePercent(rate.rateMillionths)})` }))];
  const accountOptions = lists.accounts.map((account) => ({ value: account.id, label: account.label }));
  const fallbackAccount = lists.accounts.find((account) => account.isDefault)?.id ?? lists.accounts[0]?.id ?? null;
  return (
    <div className="flex flex-col gap-2" data-testid="lines-grid">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] border-separate border-spacing-y-1 text-sm">
          <thead>
            <tr className="text-left text-xs text-fg-muted">
              <th className="w-44 px-1 font-medium">Item</th>
              <th className="px-1 font-medium">Description</th>
              <th className="w-24 px-1 text-right font-medium">Quantity</th>
              <th className="w-28 px-1 text-right font-medium">Price</th>
              <th className="w-44 px-1 font-medium">Tax</th>
              {showAccounts ? <th className="w-48 px-1 font-medium">Account</th> : null}
              <th className="w-28 px-1 text-right font-medium">Amount</th>
              <th className="w-8" aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => {
              const math = lineMath(line, lists);
              const problem = errors[`lines.${index}.quantity`] ?? errors[`lines.${index}.accountId`] ?? errors[`lines.${index}.description`] ?? errors[`lines.${index}.taxRateId`];
              return (
                <tr key={line.key} data-testid="line-row" className="align-top">
                  <td className="px-1">
                    <GridSelect size="sm" value={line.itemId ?? NONE} onValueChange={(value) => pickItem(index, value === NONE ? null : value)} options={itemOptions} aria-label={`Line ${index + 1} item`} data-testid={`line-${index}-item`} />
                  </td>
                  <td className="px-1">
                    <Input size="sm" value={line.description} onChange={(event) => set(index, { description: event.target.value })} aria-label={`Line ${index + 1} description`} invalid={Boolean(problem)} data-testid={`line-${index}-description`} />
                    {problem ? <p className="mt-0.5 text-2xs font-medium text-danger-text">{problem}</p> : null}
                  </td>
                  <td className="px-1">
                    <Input size="sm" inputMode="decimal" className="text-right tabular-nums" value={line.quantity} onChange={(event) => set(index, { quantity: event.target.value })} aria-label={`Line ${index + 1} quantity`} data-testid={`line-${index}-quantity`} />
                  </td>
                  <td className="px-1">
                    <Input size="sm" inputMode="decimal" className="text-right tabular-nums" value={line.unitPrice} onChange={(event) => set(index, { unitPrice: event.target.value })} aria-label={`Line ${index + 1} price`} data-testid={`line-${index}-price`} />
                  </td>
                  <td className="px-1">
                    <GridSelect size="sm" value={line.taxRateId ?? NONE} onValueChange={(value) => set(index, { taxRateId: value === NONE ? null : value })} options={rateOptions} aria-label={`Line ${index + 1} tax rate`} data-testid={`line-${index}-tax`} />
                  </td>
                  {showAccounts ? (
                    <td className="px-1">
                      <GridSelect size="sm" value={line.accountId ?? fallbackAccount ?? undefined} onValueChange={(value) => set(index, { accountId: value })} options={accountOptions} aria-label={`Line ${index + 1} account`} />
                    </td>
                  ) : null}
                  <td className="px-1 pt-1.5 text-right tabular-nums" data-testid={`line-${index}-amount`}>
                    {math ? formatCents(math.amountCents) : <span className="text-fg-muted">Check the numbers</span>}
                    {math && math.taxCents !== BigInt(0) ? <span className="block text-2xs text-fg-muted">tax {formatCents(math.taxCents)}</span> : null}
                  </td>
                  <td className="px-1">
                    <IconButton label={`Remove line ${index + 1}`} icon={<Trash2 aria-hidden />} size="sm" onClick={() => onChange(lines.filter((_, at) => at !== index))} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div>
        <Button variant="secondary" size="sm" leadingIcon={<Plus aria-hidden />} onClick={() => onChange([...lines, blankLine(taxExempt ? null : defaultRateId)])} data-testid="add-line">
          Add a line
        </Button>
      </div>
    </div>
  );
}

/** The lines as an action sends them. A line without an account gets the default income account. */
export function linesForSave(lines: readonly EditorLine[], lists: InvoiceEditorLists) {
  return lines.map((line) => ({
    itemId: line.itemId,
    description: line.description,
    quantity: line.quantity.trim(),
    unitPrice: line.unitPrice.trim(),
    accountId: line.accountId ?? (line.itemId ? null : (lists.accounts.find((account) => account.isDefault)?.id ?? null)),
    taxRateId: line.taxRateId,
    serviceDate: null,
  }));
}
