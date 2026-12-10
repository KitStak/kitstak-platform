'use client';
/**
 * The small Bank dialogs (SPEC 4.9, 6): add a bank or card account, the account's details (last 4
 * digits and the starting statement balance a reconciliation counts from), record a transfer
 * between two of your accounts, and void one.
 */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeftRight, Plus, Settings2 } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogBody,
  Field,
  GridSelect,
  Input,
  IsoDatePicker,
  Textarea,
  toast,
} from '@/components/ui';
import {
  addBankAccountAction,
  recordTransferAction,
  saveBankAccountDetailsAction,
  voidTransferAction,
} from '@/server/actions/bank';
import { centsToInput, formatCents, parseMoney } from '@/lib/money';
import { routes } from '@/lib/routes';

export function AddAccountButton({ primary }: { readonly primary?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'bank' | 'card'>('bank');
  const [last4, setLast4] = useState('');
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const result = await addBankAccountAction({ name, kind, last4: last4 || null });
      if (!result.ok) {
        setErrors(result.error.fields ?? {});
        toast.error(result.error.message);
        return;
      }
      toast.success(`${name} added`);
      setOpen(false);
      router.push(routes.bankAccount(result.data));
    });
  return (
    <>
      <Button
        variant={primary ? 'primary' : 'secondary'}
        leadingIcon={<Plus aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="bank-add-account"
      >
        Add an account
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm">
          <DialogHeader
            title="Add a bank or card account"
            description="It goes into your chart of accounts, and you can bring in its statements right away."
          />
          <DialogBody className="flex flex-col gap-4">
            <Field label="Name" required error={errors.name}>
              {({ inputId, describedBy }) => (
                <Input
                  id={inputId}
                  aria-describedby={describedBy}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={kind === 'bank' ? 'Payroll checking' : 'Fuel card'}
                  maxLength={120}
                  autoFocus
                />
              )}
            </Field>
            <Field label="What it is">
              {({ inputId }) => (
                <GridSelect
                  id={inputId}
                  value={kind}
                  onValueChange={(value) => setKind(value as 'bank' | 'card')}
                  options={[
                    { value: 'bank', label: 'A bank account' },
                    { value: 'card', label: 'A company card' },
                  ]}
                  aria-label="What it is"
                />
              )}
            </Field>
            <Field
              label="Last 4 digits"
              hint="Optional. Ledger warns you when a statement is for another account."
              error={errors.last4}
            >
              {({ inputId, describedBy }) => (
                <Input
                  id={inputId}
                  aria-describedby={describedBy}
                  value={last4}
                  onChange={(event) => setLast4(event.target.value.replace(/\D/g, '').slice(0, 4))}
                  inputMode="numeric"
                  className="w-28"
                />
              )}
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={save} loading={pending} disabled={!name.trim()}>
              Add account
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function AccountDetailsButton({
  account,
}: {
  readonly account: {
    readonly id: string;
    readonly name: string;
    readonly kind: 'bank' | 'card';
    readonly last4: string | null;
    readonly openingBalanceCents: string;
    readonly openingDate: string | null;
  };
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [last4, setLast4] = useState(account.last4 ?? '');
  const [balance, setBalance] = useState(centsToInput(account.openingBalanceCents));
  const [date, setDate] = useState<string | null>(account.openingDate);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const result = await saveBankAccountDetailsAction({
        id: account.id,
        last4: last4 || null,
        openingBalance: balance,
        openingDate: date,
      });
      if (!result.ok) {
        setErrors(result.error.fields ?? {});
        toast.error(result.error.message);
        return;
      }
      toast.success('Saved');
      setOpen(false);
      router.refresh();
    });
  return (
    <>
      <Button
        variant="ghost"
        leadingIcon={<Settings2 aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="bank-account-details"
      >
        Details
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm">
          <DialogHeader
            title={`${account.name} details`}
            description="A reconciliation starts from the balance on your statement the day before the first statement you bring in."
          />
          <DialogBody className="flex flex-col gap-4">
            <Field label="Last 4 digits" error={errors.last4}>
              {({ inputId, describedBy }) => (
                <Input
                  id={inputId}
                  aria-describedby={describedBy}
                  value={last4}
                  onChange={(event) => setLast4(event.target.value.replace(/\D/g, '').slice(0, 4))}
                  inputMode="numeric"
                  className="w-28"
                />
              )}
            </Field>
            <Field
              label="Starting statement balance"
              hint={
                account.kind === 'card'
                  ? 'What you owed on the card, as a negative amount, like -2,450.00.'
                  : 'The balance the bank showed on that day.'
              }
              error={errors.openingBalance}
            >
              {({ inputId, describedBy }) => (
                <Input
                  id={inputId}
                  aria-describedby={describedBy}
                  value={balance}
                  onChange={(event) => setBalance(event.target.value)}
                  inputMode="decimal"
                  className="w-44 tabular-nums"
                />
              )}
            </Field>
            <Field
              label="On"
              hint="Lines dated on or before this day do not count toward a reconciliation."
              error={errors.openingDate}
            >
              {({ inputId, describedBy }) => (
                <IsoDatePicker id={inputId} aria-describedby={describedBy} value={date} onChange={setDate} />
              )}
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={save} loading={pending}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function TransferButton({
  accounts,
  today,
}: {
  readonly accounts: readonly { readonly id: string; readonly label: string }[];
  readonly today: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState<string | undefined>(accounts[0]?.id);
  const [to, setTo] = useState<string | undefined>(accounts[1]?.id);
  const [date, setDate] = useState<string | null>(today);
  const [amount, setAmount] = useState('');
  const [memo, setMemo] = useState('');
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [pending, start] = useTransition();
  const cents = parseMoney(amount);
  const save = () =>
    start(async () => {
      const result = await recordTransferAction({
        fromAccountId: from ?? '',
        toAccountId: to ?? '',
        transferredOn: date ?? today,
        amount,
        memo: memo || null,
      });
      if (!result.ok) {
        setErrors(result.error.fields ?? {});
        toast.error(result.error.message);
        return;
      }
      toast.success(`Transfer recorded as ${result.data.entryNumber}`);
      setOpen(false);
      setAmount('');
      setMemo('');
      router.refresh();
    });
  const options = accounts.map((account) => ({ value: account.id, label: account.label }));
  return (
    <>
      <Button
        variant="secondary"
        leadingIcon={<ArrowLeftRight aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="bank-transfer"
      >
        Record a transfer
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm">
          <DialogHeader
            title="Record a transfer"
            description="Money you moved between two of your own accounts, like paying the company card from checking. Ledger records it; it does not move money."
          />
          <DialogBody className="flex flex-col gap-4">
            <Field label="From" required error={errors.fromAccountId}>
              {({ inputId }) => (
                <GridSelect
                  id={inputId}
                  value={from}
                  onValueChange={setFrom}
                  options={options}
                  aria-label="From"
                />
              )}
            </Field>
            <Field label="To" required error={errors.toAccountId}>
              {({ inputId }) => (
                <GridSelect id={inputId} value={to} onValueChange={setTo} options={options} aria-label="To" />
              )}
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Amount" required error={errors.amount}>
                {({ inputId, describedBy }) => (
                  <Input
                    id={inputId}
                    aria-describedby={describedBy}
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                    inputMode="decimal"
                    placeholder="1,500.00"
                    className="tabular-nums"
                  />
                )}
              </Field>
              <Field label="Date" required error={errors.transferredOn}>
                {({ inputId, describedBy }) => (
                  <IsoDatePicker
                    id={inputId}
                    aria-describedby={describedBy}
                    value={date}
                    onChange={setDate}
                  />
                )}
              </Field>
            </div>
            <Field label="Note">
              {({ inputId }) => (
                <Input
                  id={inputId}
                  value={memo}
                  onChange={(event) => setMemo(event.target.value)}
                  maxLength={500}
                  placeholder="November card payment"
                />
              )}
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={save}
              loading={pending}
              disabled={!from || !to || from === to || cents === null || cents <= BigInt(0)}
            >
              {cents !== null && cents > BigInt(0) ? `Record ${formatCents(cents)}` : 'Record transfer'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function VoidTransferButton({ id, label }: { readonly id: string; readonly label: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [pending, start] = useTransition();
  const run = () =>
    start(async () => {
      const result = await voidTransferAction({ id, reason });
      if (!result.ok) return void toast.error(result.error.message);
      toast.success('Transfer void');
      setOpen(false);
      router.refresh();
    });
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Void
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm">
          <DialogHeader
            title="Void this transfer?"
            description={`${label}. Its entry is reversed on its own date.`}
          />
          <DialogBody>
            <Field label="Why" required>
              {({ inputId }) => (
                <Textarea
                  id={inputId}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  rows={2}
                  maxLength={500}
                  placeholder="Entered twice"
                />
              )}
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Keep it
            </Button>
            <Button variant="danger" onClick={run} loading={pending} disabled={!reason.trim()}>
              Void transfer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
