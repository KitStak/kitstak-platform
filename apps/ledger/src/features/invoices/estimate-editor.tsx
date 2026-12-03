'use client';
/**
 * The estimate editor: the invoice editor's customer, lines grid and totals, with a good until date
 * instead of terms. An estimate posts nothing. Send gives it its EST number and emails the PDF with
 * a link where the customer accepts or turns it down.
 */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Eye, Save, Send } from 'lucide-react';
import {
  Button,
  Combobox,
  ConfirmDialog,
  Field,
  Input,
  IsoDatePicker,
  Switch,
  Textarea,
  toast,
} from '@/components/ui';
import { Panel } from '@/components/layout/page';
import {
  createEstimateAction,
  deleteEstimateAction,
  sendEstimateAction,
  updateEstimateAction,
} from '@/server/actions/estimates';
import type { InvoiceEditorLists } from '@/server/domain/invoice-reads';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import {
  EditorTotals,
  LinesGrid,
  blankLine,
  linesForSave,
  newLineKey,
  totalsWithDiscount,
  type EditorLine,
} from './lines-grid';
import { InvoiceFiles } from './invoice-files';
import type { DiscountInput } from '@/lib/calc/discount';
import type { InvoiceFileRow } from '@/server/domain/attachments';

export interface EstimateInitial {
  readonly id: string | null;
  readonly version: number | null;
  readonly status: 'draft' | 'sent';
  /** It went by email at least once (Send again), or was only marked as sent (Email it). */
  readonly emailed: boolean;
  readonly number: string | null;
  readonly customerId: string | null;
  readonly issueDate: string;
  readonly expiresOn: string | null;
  readonly poNumber: string;
  readonly memo: string;
  readonly internalNote: string;
  readonly lines: readonly Omit<EditorLine, 'key'>[];
  readonly discount: DiscountInput | null;
  /** Files on the estimate; they go with its email when ticked, and onto the invoice it becomes. */
  readonly files: readonly InvoiceFileRow[];
}

type Errors = Readonly<Record<string, string>>;

export function EstimateEditor({
  initial,
  lists,
  today,
}: {
  readonly initial: EstimateInitial;
  readonly lists: InvoiceEditorLists;
  readonly today: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [customerId, setCustomerId] = useState<string | null>(initial.customerId);
  const [issueDate, setIssueDate] = useState(initial.issueDate);
  const [expiresOn, setExpiresOn] = useState<string | null>(initial.expiresOn);
  const [poNumber, setPoNumber] = useState(initial.poNumber);
  const [memo, setMemo] = useState(initial.memo);
  const [internalNote, setInternalNote] = useState(initial.internalNote);
  const [lines, setLines] = useState<EditorLine[]>(() =>
    initial.lines.length > 0 ? initial.lines.map((line) => ({ ...line, key: newLineKey() })) : [blankLine()],
  );
  const [discount, setDiscount] = useState<DiscountInput | null>(initial.discount);
  const [showAccounts, setShowAccounts] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'send' | 'mark' | 'delete' | null>(null);
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState<{ id: string | null; version: number | null }>({
    id: initial.id,
    version: initial.version,
  });

  const customer = lists.customers.find((row) => row.id === customerId) ?? null;
  const total = useMemo(
    () => totalsWithDiscount(lines, lists, discount).totals.totalCents,
    [lines, lists, discount],
  );
  const sendTo = customer?.billingEmails.join(', ') ?? '';
  const sent = initial.status === 'sent';

  const pickCustomer = (id: string | null) => {
    setCustomerId(id);
    const next = lists.customers.find((row) => row.id === id);
    if (next)
      setLines((current) =>
        current.map((line) =>
          line.itemId === null && line.description === ''
            ? { ...line, taxRateId: next.taxExempt ? null : next.defaultTaxRateId }
            : next.taxExempt
              ? { ...line, taxRateId: null }
              : line,
        ),
      );
  };

  const input = () => ({
    customerId: customerId ?? '',
    issueDate,
    expiresOn,
    poNumber: poNumber || null,
    memo: memo || null,
    internalNote: internalNote || null,
    lines: linesForSave(lines, lists),
    discount:
      discount && discount.value.trim() !== '' ? { kind: discount.kind, value: discount.value.trim() } : null,
  });

  const fail = (error: { message: string; fields?: Readonly<Record<string, string>> }) => {
    setErrors(error.fields ?? {});
    setProblem(error.message);
    toast.error(error.message);
  };

  const save = async (): Promise<string | null> => {
    setErrors({});
    setProblem(null);
    if (!customerId) {
      fail({ message: 'Pick a customer.', fields: { customerId: 'Pick a customer.' } });
      return null;
    }
    if (saved.id) {
      const result = await updateEstimateAction({ ...input(), id: saved.id, version: saved.version ?? 0 });
      if (!result.ok) {
        fail(result.error);
        return null;
      }
      setSaved({ id: saved.id, version: (saved.version ?? 0) + 1 });
      return saved.id;
    }
    const result = await createEstimateAction(input());
    if (!result.ok) {
      fail(result.error);
      return null;
    }
    setSaved({ id: result.data.id, version: 1 });
    return result.data.id;
  };

  const onSave = () =>
    startTransition(async () => {
      const id = await save();
      if (!id) return;
      toast.success(sent ? 'Changes saved. Send it again so the customer sees them.' : 'Draft saved');
      router.replace(routes.estimate(initial.number ?? id));
      router.refresh();
    });

  const onSend = (email: boolean) =>
    startTransition(async () => {
      const id = await save();
      setConfirm(null);
      if (!id) return;
      const result = await sendEstimateAction({ id, email, message: message || null });
      if (!result.ok) return fail(result.error);
      toast.success(
        email ? `${result.data.number} sent to ${sendTo}` : `${result.data.number} marked as sent`,
      );
      router.push(routes.estimate(result.data.number));
      router.refresh();
    });

  const onPreview = () =>
    startTransition(async () => {
      const id = await save();
      if (!id) return;
      window.open(`/api/v1/estimates/${id}/pdf`, '_blank', 'noopener');
      if (!initial.id) router.replace(routes.estimate(id));
    });

  const onDelete = () =>
    startTransition(async () => {
      if (!saved.id) return router.push(routes.estimates());
      const result = await deleteEstimateAction({ id: saved.id });
      setConfirm(null);
      if (!result.ok) return fail(result.error);
      toast.success('Draft deleted');
      router.push(routes.estimates());
      router.refresh();
    });

  const customerOptions = lists.customers.map((row) => ({
    value: row.id,
    label: row.name,
    description: row.billingEmails[0] ?? 'No invoice email yet',
    keywords: [row.code],
  }));

  return (
    <div className="flex flex-col gap-4" data-testid="estimate-editor">
      <Panel>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Field label="Customer" required error={errors.customerId ?? null} className="md:col-span-2">
            {({ inputId }) => (
              <Combobox
                id={inputId}
                value={customerId}
                onValueChange={pickCustomer}
                options={customerOptions}
                placeholder="Pick a customer"
                searchPlaceholder="Search customers"
                emptyMessage="No customer by that name. Add one on Customers."
                aria-label="Customer"
              />
            )}
          </Field>
          <Field label="Estimate date" required error={errors.issueDate ?? null}>
            {({ inputId }) => (
              <IsoDatePicker
                id={inputId}
                value={issueDate}
                onChange={(value) => setIssueDate(value ?? today)}
                aria-label="Estimate date"
              />
            )}
          </Field>
          <Field
            label="Good until"
            hint="The last day this price holds. Leave it blank for no end."
            error={errors.expiresOn ?? null}
          >
            {({ inputId }) => (
              <IsoDatePicker
                id={inputId}
                value={expiresOn}
                onChange={setExpiresOn}
                clearable
                aria-label="Good until"
                placeholder="No end"
              />
            )}
          </Field>
          <Field label="PO number">
            {({ inputId }) => (
              <Input id={inputId} value={poNumber} onChange={(event) => setPoNumber(event.target.value)} />
            )}
          </Field>
        </div>
        {customer && customer.billingEmails.length === 0 ? (
          <p className="mt-3 text-sm text-warning-text">
            {customer.name} has no invoice email yet. Save it, or mark it sent; to email it, add an email on
            the customer first.
          </p>
        ) : null}
      </Panel>

      <Panel
        title="Lines"
        action={
          <Switch checked={showAccounts} onCheckedChange={setShowAccounts} label="Show accounts" size="sm" />
        }
      >
        <LinesGrid
          lines={lines}
          lists={lists}
          onChange={setLines}
          showAccounts={showAccounts}
          taxExempt={customer?.taxExempt ?? false}
          defaultRateId={customer?.defaultTaxRateId ?? null}
          errors={errors}
        />
        <div className="mt-4">
          <EditorTotals lines={lines} lists={lists} discount={discount} onDiscountChange={setDiscount} />
          {errors.discount ? (
            <p className="mt-2 text-right text-sm text-danger-text">{errors.discount}</p>
          ) : null}
        </div>
      </Panel>

      <Panel title="Files">
        {saved.id ? (
          <InvoiceFiles
            invoiceId={saved.id}
            initial={initial.files}
            canChange
            documentKind="estimate"
          />
        ) : (
          <p className="text-sm text-fg-secondary">
            Save the draft first, then add a drawing, a photo or a PDF. Ticked files go with the email, and
            all of them move to the invoice when you turn it into one.
          </p>
        )}
      </Panel>

      <Panel>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Note on the estimate" hint="The customer sees this on the PDF and the view page.">
            {({ inputId }) => (
              <Textarea id={inputId} value={memo} onChange={(event) => setMemo(event.target.value)} />
            )}
          </Field>
          <Field label="Note for your team" hint="Only people in Ledger see this.">
            {({ inputId }) => (
              <Textarea
                id={inputId}
                value={internalNote}
                onChange={(event) => setInternalNote(event.target.value)}
              />
            )}
          </Field>
        </div>
      </Panel>

      {problem ? (
        <p
          role="alert"
          className="rounded-md border border-danger bg-danger-subtle px-3 py-2 text-sm text-danger-text"
        >
          {problem}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {!sent ? (
          <Button variant="danger-ghost" onClick={() => setConfirm('delete')} disabled={pending}>
            {saved.id ? 'Delete draft' : 'Cancel'}
          </Button>
        ) : null}
        <Button
          variant="secondary"
          leadingIcon={<Eye aria-hidden />}
          onClick={onPreview}
          loading={pending}
          data-testid="estimate-preview"
        >
          Preview PDF
        </Button>
        <Button
          variant="secondary"
          leadingIcon={<Save aria-hidden />}
          onClick={onSave}
          loading={pending}
          data-testid="estimate-save"
        >
          {sent ? 'Save changes' : 'Save draft'}
        </Button>
        {!sent ? (
          <Button
            variant="secondary"
            onClick={() => setConfirm('mark')}
            disabled={pending || !customerId || total <= BigInt(0)}
            title={total <= BigInt(0) ? 'Add a price first' : undefined}
            data-testid="estimate-mark-sent"
          >
            Mark as sent
          </Button>
        ) : null}
        <Button
          leadingIcon={<Send aria-hidden />}
          onClick={() => setConfirm('send')}
          disabled={pending || !customerId || sendTo === '' || total <= BigInt(0)}
          data-testid="estimate-send"
        >
          {sent ? (initial.emailed ? 'Send again' : 'Email it') : 'Send'}
        </Button>
      </div>

      <ConfirmDialog
        open={confirm === 'send'}
        onOpenChange={(open) => setConfirm(open ? 'send' : null)}
        title={`Send this estimate for ${formatCents(total)}?`}
        description={`${initial.number ? `It keeps its number ${initial.number}` : 'It gets its EST number now'} and goes to ${sendTo} with the PDF and a link to accept it. Nothing goes in the books.`}
        confirmLabel="Send"
        loading={pending}
        onConfirm={() => onSend(true)}
      >
        <Field label="A note in the email" hint="Optional. It shows under the greeting.">
          {({ inputId }) => (
            <Textarea
              id={inputId}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              data-testid="estimate-message"
            />
          )}
        </Field>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'mark'}
        onOpenChange={(open) => setConfirm(open ? 'mark' : null)}
        title={`Mark this estimate for ${formatCents(total)} as sent?`}
        description="It gets its EST number. No email is sent: use this when you gave it to the customer another way."
        confirmLabel="Mark as sent"
        loading={pending}
        onConfirm={() => onSend(false)}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(open) => setConfirm(open ? 'delete' : null)}
        title={saved.id ? 'Delete this draft?' : 'Leave without saving?'}
        description={saved.id ? 'A draft has no number, so nothing is lost.' : 'Nothing has been saved yet.'}
        confirmLabel={saved.id ? 'Delete draft' : 'Leave'}
        destructive
        loading={pending}
        onConfirm={onDelete}
      />
    </div>
  );
}
