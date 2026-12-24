'use client';
/**
 * Create from this line (SPEC 4.9): when nothing in Ledger is behind a bank line, record it from the
 * line in one step and match it. Money in: a customer paid (applied to their oldest invoices first,
 * any rest kept as their credit), money from another of your accounts, or other money in. Money
 * out: a vendor was paid (their oldest approved bills first), money to another of your accounts, or
 * other spending or a fee. A bank rule fills in the account and note. A card charge can also become
 * an expense with its receipt, on the New expense screen.
 */
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Building2, Camera, ArrowLeftRight, Receipt, User } from 'lucide-react';
import {
  Button,
  Combobox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Input,
  toast,
} from '@/components/ui';
import { createFromLineAction } from '@/server/actions/bank';
import type { BankAccountView, BankLineDto } from '@/server/domain/bank-reads';
import { formatIsoDate } from '@/lib/dates';
import { routes } from '@/lib/routes';
import { directionWords, lineAmount } from './words';
import type { LineAccount } from './line-list';

type Kind = 'customer_payment' | 'vendor_payment' | 'transfer' | 'other';

export function CreateDialog({
  line,
  account,
  options,
  onClose,
}: {
  readonly line: BankLineDto;
  readonly account: LineAccount;
  readonly options: BankAccountView['options'];
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const moneyIn = BigInt(line.amountCents) > BigInt(0);
  const kinds: {
    readonly kind: Kind;
    readonly title: string;
    readonly text: string;
    readonly icon: React.ReactNode;
  }[] = [
    ...(moneyIn && account.kind === 'bank'
      ? [
          {
            kind: 'customer_payment' as const,
            title: 'A customer paid',
            text: 'Records their payment into this account and pays their oldest invoices first.',
            icon: <User aria-hidden className="size-4" />,
          },
        ]
      : []),
    ...(!moneyIn
      ? [
          {
            kind: 'vendor_payment' as const,
            title: 'A vendor was paid',
            text: 'Records a payment of their approved bills, oldest first.',
            icon: <Building2 aria-hidden className="size-4" />,
          },
        ]
      : []),
    {
      kind: 'transfer',
      title: moneyIn ? 'Money from another of your accounts' : 'Money to another of your accounts',
      text: 'Like paying the company card from checking.',
      icon: <ArrowLeftRight aria-hidden className="size-4" />,
    },
    {
      kind: 'other',
      title: moneyIn ? 'Other money in' : 'Other spending or a fee',
      text: moneyIn
        ? 'Interest, a refund from a vendor, owner money.'
        : 'A bank fee, software, anything without a bill.',
      icon: <Receipt aria-hidden className="size-4" />,
    },
  ];
  const ruleKind: Kind | null = line.rule
    ? line.rule.vendorId && !moneyIn
      ? 'vendor_payment'
      : line.rule.accountId
        ? 'other'
        : null
    : null;
  const [kind, setKind] = useState<Kind>(ruleKind ?? kinds[0]!.kind);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [vendorId, setVendorId] = useState<string | null>(line.rule?.vendorId ?? null);
  const [otherAccountId, setOtherAccountId] = useState<string | null>(options.otherAccounts[0]?.id ?? null);
  const [accountId, setAccountId] = useState<string | null>(
    line.rule?.accountId ?? (moneyIn ? null : options.feeAccountId),
  );
  const [memo, setMemo] = useState(line.rule?.memo ?? line.description);
  const [pending, start] = useTransition();

  const ready =
    (kind === 'customer_payment' && customerId) ||
    (kind === 'vendor_payment' && vendorId) ||
    (kind === 'transfer' && otherAccountId) ||
    (kind === 'other' && accountId);

  const save = () =>
    start(async () => {
      const create =
        kind === 'customer_payment'
          ? { kind, customerId: customerId ?? '', memo }
          : kind === 'vendor_payment'
            ? { kind, vendorId: vendorId ?? '', memo }
            : kind === 'transfer'
              ? { kind, otherAccountId: otherAccountId ?? '', memo }
              : { kind, accountId: accountId ?? '', memo };
      const result = await createFromLineAction({ lineId: line.id, create });
      if (!result.ok) return void toast.error(result.error.message);
      toast.success(`${result.data.label} and matched`);
      onClose();
      router.refresh();
    });

  const expenseHref = `${routes.newExpense()}?${new URLSearchParams({ amount: lineAmount(line.amountCents).replace(/[$,]/g, ''), spentOn: line.postedOn, merchant: line.description.slice(0, 80), from: account.accountId }).toString()}`;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="md">
        <DialogHeader
          title="Create from this line"
          description={`${formatIsoDate(line.postedOn)}, ${line.description}. ${directionWords(line.amountCents)} ${lineAmount(line.amountCents)}.`}
        />
        <DialogBody className="flex flex-col gap-4">
          <fieldset className="grid gap-2" aria-label="What was it?">
            <legend className="mb-1 text-xs font-medium text-fg-secondary">What was it?</legend>
            {kinds.map((option) => (
              <label
                key={option.kind}
                className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 text-sm ${kind === option.kind ? 'border-primary bg-selected/40' : 'border-border-subtle hover:bg-hover'}`}
              >
                <input
                  type="radio"
                  name="create-kind"
                  value={option.kind}
                  checked={kind === option.kind}
                  onChange={() => setKind(option.kind)}
                  className="mt-1 accent-[var(--primary)]"
                />
                <span className="mt-0.5 text-fg-secondary">{option.icon}</span>
                <span>
                  <span className="block font-medium text-fg">{option.title}</span>
                  <span className="block text-xs text-fg-muted">{option.text}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {kind === 'customer_payment' ? (
            <Field label="Customer" required>
              {({ inputId }) => (
                <Combobox
                  id={inputId}
                  value={customerId}
                  onValueChange={setCustomerId}
                  options={options.customers.map((row) => ({ value: row.id, label: row.label }))}
                  placeholder="Who paid"
                  searchPlaceholder="Search customers"
                  emptyMessage="No customer by that name."
                  aria-label="Customer"
                />
              )}
            </Field>
          ) : null}
          {kind === 'vendor_payment' ? (
            <Field label="Vendor" required>
              {({ inputId }) => (
                <Combobox
                  id={inputId}
                  value={vendorId}
                  onValueChange={setVendorId}
                  options={options.vendors.map((row) => ({ value: row.id, label: row.label }))}
                  placeholder={(vendorId && line.rule?.vendorName) || 'Who you paid'}
                  searchPlaceholder="Search vendors"
                  emptyMessage="No vendor by that name."
                  aria-label="Vendor"
                />
              )}
            </Field>
          ) : null}
          {kind === 'transfer' ? (
            <Field
              label={moneyIn ? 'It came from' : 'It went to'}
              required
              hint={
                options.otherAccounts.length === 0
                  ? 'Add your other bank or card account on Bank first.'
                  : undefined
              }
            >
              {({ inputId }) => (
                <Combobox
                  id={inputId}
                  value={otherAccountId}
                  onValueChange={setOtherAccountId}
                  options={options.otherAccounts.map((row) => ({ value: row.id, label: row.label }))}
                  placeholder="Pick the account"
                  aria-label="Other account"
                />
              )}
            </Field>
          ) : null}
          {kind === 'other' ? (
            <Field
              label={moneyIn ? 'Where it goes in your books' : 'What it was for'}
              required
              hint={line.rule ? `Filled in by your rule for "${line.rule.contains}".` : undefined}
            >
              {({ inputId }) => (
                <Combobox
                  id={inputId}
                  value={accountId}
                  onValueChange={setAccountId}
                  options={options.accounts.map((row) => ({ value: row.id, label: row.label }))}
                  placeholder="Pick an account"
                  searchPlaceholder="Search accounts"
                  emptyMessage="No account by that name."
                  aria-label="Account"
                />
              )}
            </Field>
          ) : null}
          <Field label="Note">
            {({ inputId }) => (
              <Input
                id={inputId}
                value={memo}
                onChange={(event) => setMemo(event.target.value)}
                maxLength={500}
              />
            )}
          </Field>
          {account.kind === 'card' && !moneyIn ? (
            <p className="rounded-lg bg-muted px-3 py-2 text-sm text-fg-secondary">
              Have the receipt?{' '}
              <Link
                href={expenseHref}
                className="inline-flex items-center gap-1 font-medium text-fg-link hover:underline"
              >
                <Camera aria-hidden className="size-3.5" />
                Make it an expense instead
              </Link>
              . Once it is approved, it shows here to confirm.
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={pending} disabled={!ready} data-testid="bank-create-confirm">
            Record and match {lineAmount(line.amountCents)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
