'use client';
/**
 * The invoice and credit note editor (SPEC 6 `/invoices/new`, drafts on `/invoices/[ref]`): customer,
 * dates and terms, the lines grid, memo and PO number, with live totals. A draft saves as a draft;
 * Send asks first ("Send INV for $15,985.66 to ap@harborroast.example?"), then numbers, posts and
 * emails it with the PDF and a view link. Mark as sent posts without email. A sent invoice opens
 * here only while its month is open and nothing is applied, and saving it says what happens.
 */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Eye, Save, Send } from 'lucide-react';
import {
  Button,
  Checkbox,
  Combobox,
  ConfirmDialog,
  Field,
  GridSelect,
  Input,
  IsoDatePicker,
  Switch,
  Textarea,
  toast,
} from '@/components/ui';
import { Panel } from '@/components/layout/page';
import {
  createInvoiceAction,
  deleteInvoiceDraftAction,
  editSentInvoiceAction,
  sendInvoiceAction,
  updateInvoiceDraftAction,
} from '@/server/actions/invoices';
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
import type { DiscountInput } from '@/lib/calc/discount';

export interface EditorInitial {
  readonly id: string | null;
  readonly version: number | null;
  readonly customerId: string | null;
  readonly issueDate: string;
  readonly termsId: string | null;
  readonly dueDate: string | null;
  readonly poNumber: string;
  readonly memo: string;
  readonly internalNote: string;
  readonly lines: readonly Omit<EditorLine, 'key'>[];
  readonly discount: DiscountInput | null;
}

export interface InvoiceEditorProps {
  readonly kind: 'invoice' | 'credit_note';
  /** `draft` saves drafts; `sent` changes a sent invoice (reverse, then post again). */
  readonly mode: 'draft' | 'sent';
  readonly number?: string | null;
  readonly initial: EditorInitial;
  readonly lists: InvoiceEditorLists;
  readonly today: string;
}

const NONE = '__none__';

type Errors = Readonly<Record<string, string>>;

export function InvoiceEditor({ kind, mode, number, initial, lists, today }: InvoiceEditorProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [customerId, setCustomerId] = useState<string | null>(initial.customerId);
  const [issueDate, setIssueDate] = useState<string>(initial.issueDate);
  const [termsId, setTermsId] = useState<string | null>(initial.termsId);
  const [dueDate, setDueDate] = useState<string | null>(initial.dueDate);
  const [poNumber, setPoNumber] = useState(initial.poNumber);
  const [memo, setMemo] = useState(initial.memo);
  const [internalNote, setInternalNote] = useState(initial.internalNote);
  const [discount, setDiscount] = useState<DiscountInput | null>(initial.discount);
  const [lines, setLines] = useState<EditorLine[]>(() =>
    initial.lines.length > 0 ? initial.lines.map((line) => ({ ...line, key: newLineKey() })) : [blankLine()],
  );
  const [showAccounts, setShowAccounts] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'send' | 'mark' | 'delete' | null>(null);
  const [resend, setResend] = useState(false);
  const [saved, setSaved] = useState<{ id: string | null; version: number | null }>({
    id: initial.id,
    version: initial.version,
  });

  const customer = lists.customers.find((row) => row.id === customerId) ?? null;
  const word = kind === 'invoice' ? 'invoice' : 'credit note';
  const total = useMemo(
    () => totalsWithDiscount(lines, lists, discount).totals.totalCents,
    [lines, lists, discount],
  );

  const pickCustomer = (id: string | null) => {
    setCustomerId(id);
    const next = lists.customers.find((row) => row.id === id);
    if (mode === 'draft' && !initial.id) setTermsId(next?.termsId ?? null);
    // New lines start with the customer's tax: none when exempt, else their default rate (SPEC 4.5.5).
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
    termsId,
    dueDate,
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

  /** Saves the draft and returns its id, or null when it did not save. */
  const saveDraft = async (): Promise<string | null> => {
    setErrors({});
    setProblem(null);
    if (!customerId) {
      fail({ message: 'Pick a customer.', fields: { customerId: 'Pick a customer.' } });
      return null;
    }
    if (saved.id) {
      const result = await updateInvoiceDraftAction({
        ...input(),
        id: saved.id,
        version: saved.version ?? 0,
      });
      if (!result.ok) {
        fail(result.error);
        return null;
      }
      setSaved({ id: saved.id, version: (saved.version ?? 0) + 1 });
      return saved.id;
    }
    const result = await createInvoiceAction({ ...input(), kind });
    if (!result.ok) {
      fail(result.error);
      return null;
    }
    setSaved({ id: result.data.id, version: 1 });
    return result.data.id;
  };

  const onSave = () =>
    startTransition(async () => {
      if (mode === 'sent') {
        const result = await editSentInvoiceAction({
          ...input(),
          id: saved.id!,
          version: saved.version ?? 0,
          resend,
        });
        if (!result.ok) return fail(result.error);
        toast.success(
          result.data.emailed
            ? `${number} saved and sent again`
            : `${number} saved. The old entry was reversed and the new one posted.`,
        );
        router.push(routes.invoice(number ?? saved.id!));
        router.refresh();
        return;
      }
      const id = await saveDraft();
      if (!id) return;
      toast.success('Draft saved');
      if (!initial.id) router.replace(routes.invoice(id));
      router.refresh();
    });

  const onSend = (email: boolean) =>
    startTransition(async () => {
      const id = await saveDraft();
      setConfirm(null);
      if (!id) return;
      const result = await sendInvoiceAction({ id, email });
      if (!result.ok) return fail(result.error);
      toast.success(
        email
          ? `${result.data.number} sent to ${customer?.billingEmails.join(', ')}`
          : `${result.data.number} marked as sent`,
      );
      router.push(routes.invoice(result.data.number));
      router.refresh();
    });

  const onPreview = () =>
    startTransition(async () => {
      const id = await saveDraft();
      if (!id) return;
      window.open(`/api/v1/invoices/${id}/pdf`, '_blank', 'noopener');
      if (!initial.id) router.replace(routes.invoice(id));
    });

  const onDelete = () =>
    startTransition(async () => {
      if (!saved.id) return router.push(routes.invoices());
      const result = await deleteInvoiceDraftAction({ id: saved.id });
      setConfirm(null);
      if (!result.ok) return fail(result.error);
      toast.success('Draft deleted');
      router.push(routes.invoices('drafts'));
      router.refresh();
    });

  const customerOptions = lists.customers.map((row) => ({
    value: row.id,
    label: row.name,
    description: row.billingEmails[0] ?? 'No invoice email yet',
    keywords: [row.code],
  }));
  const termOptions = [
    { value: NONE, label: 'Customer or workspace default' },
    ...lists.terms.map((row) => ({ value: row.id, label: row.name })),
  ];
  const sendTo = customer?.billingEmails.join(', ') ?? '';

  return (
    <div className="flex flex-col gap-4" data-testid="invoice-editor">
      <Panel>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Field label="Customer" required error={errors.customerId ?? null} className="md:col-span-2">
            {({ inputId }) => (
              <Combobox
                id={inputId}
                disabled={mode === 'sent'}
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
          <Field
            label={kind === 'invoice' ? 'Invoice date' : 'Date'}
            required
            error={errors.issueDate ?? null}
          >
            {({ inputId }) => (
              <IsoDatePicker
                id={inputId}
                value={issueDate}
                onChange={(value) => setIssueDate(value ?? today)}
                aria-label={kind === 'invoice' ? 'Invoice date' : 'Date'}
              />
            )}
          </Field>
          {kind === 'invoice' ? (
            <Field label="Terms" hint={dueDate ? 'A typed due date wins over the terms.' : undefined}>
              {({ inputId }) => (
                <GridSelect
                  id={inputId}
                  value={termsId ?? NONE}
                  onValueChange={(value) => setTermsId(value === NONE ? null : value)}
                  options={termOptions}
                  aria-label="Terms"
                />
              )}
            </Field>
          ) : null}
          {kind === 'invoice' ? (
            <Field label="Due date" hint="Leave it blank to use the terms." error={errors.dueDate ?? null}>
              {({ inputId }) => (
                <IsoDatePicker
                  id={inputId}
                  value={dueDate}
                  onChange={setDueDate}
                  clearable
                  aria-label="Due date"
                  placeholder="From the terms"
                />
              )}
            </Field>
          ) : null}
          <Field label="PO number">
            {({ inputId }) => (
              <Input
                id={inputId}
                value={poNumber}
                onChange={(event) => setPoNumber(event.target.value)}
                data-testid="po-number"
              />
            )}
          </Field>
        </div>
        {customer && customer.billingEmails.length === 0 ? (
          <p className="mt-3 text-sm text-warning-text">
            {customer.name} has no invoice email yet. You can save a draft or use Mark as sent; to email it,
            add an email on the customer first.
          </p>
        ) : null}
        {customer?.taxExempt ? (
          <p className="mt-3 text-sm text-fg-secondary">
            {customer.name} is tax exempt, so new lines start with no tax.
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
          <EditorTotals
            lines={lines}
            lists={lists}
            discount={discount}
            onDiscountChange={kind === 'invoice' ? setDiscount : undefined}
          />
          {errors.discount ? (
            <p className="mt-2 text-right text-sm text-danger-text">{errors.discount}</p>
          ) : null}
        </div>
      </Panel>

      <Panel>
        <div className="grid gap-4 md:grid-cols-2">
          <Field
            label={kind === 'invoice' ? 'Note on the invoice' : 'Note on the credit note'}
            hint="The customer sees this on the PDF."
          >
            {({ inputId }) => (
              <Textarea
                id={inputId}
                value={memo}
                onChange={(event) => setMemo(event.target.value)}
                data-testid="memo"
              />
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
        {mode === 'draft' ? (
          <>
            <Button variant="danger-ghost" onClick={() => setConfirm('delete')} disabled={pending}>
              {saved.id ? 'Delete draft' : 'Cancel'}
            </Button>
            <Button
              variant="secondary"
              leadingIcon={<Eye aria-hidden />}
              onClick={onPreview}
              loading={pending}
              data-testid="preview-pdf"
            >
              Preview PDF
            </Button>
            <Button
              variant="secondary"
              leadingIcon={<Save aria-hidden />}
              onClick={onSave}
              loading={pending}
              data-testid="save-draft"
            >
              Save draft
            </Button>
            <Button
              variant="secondary"
              onClick={() => setConfirm('mark')}
              disabled={pending || !customerId}
              data-testid="mark-sent"
            >
              {kind === 'invoice' ? 'Mark as sent' : 'Issue'}
            </Button>
            <Button
              leadingIcon={<Send aria-hidden />}
              onClick={() => setConfirm('send')}
              disabled={pending || !customerId || sendTo === ''}
              data-testid="send-invoice"
            >
              Send
            </Button>
          </>
        ) : (
          <>
            <Checkbox
              checked={resend}
              onCheckedChange={(next) => setResend(next === true)}
              label="Email it to the customer again"
              data-testid="resend-on-save"
            />
            <Button
              variant="ghost"
              onClick={() => router.push(routes.invoice(number ?? saved.id!))}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button
              leadingIcon={<Save aria-hidden />}
              onClick={onSave}
              loading={pending}
              data-testid="save-sent"
            >
              Save changes
            </Button>
          </>
        )}
      </div>

      <ConfirmDialog
        open={confirm === 'send'}
        onOpenChange={(open) => setConfirm(open ? 'send' : null)}
        title={`Send this ${word} for ${formatCents(total)}?`}
        description={`It gets its number now and goes to ${sendTo} with the PDF attached and a link to view it.`}
        confirmLabel="Send"
        loading={pending}
        onConfirm={() => onSend(true)}
      />
      <ConfirmDialog
        open={confirm === 'mark'}
        onOpenChange={(open) => setConfirm(open ? 'mark' : null)}
        title={
          kind === 'invoice'
            ? `Mark this invoice for ${formatCents(total)} as sent?`
            : `Issue this credit note for ${formatCents(total)}?`
        }
        description={
          kind === 'invoice'
            ? 'It gets its number and counts as money owed to you. No email is sent: use this when you sent it another way.'
            : 'It gets its number and takes this amount off what the customer owes. No email is sent.'
        }
        confirmLabel={kind === 'invoice' ? 'Mark as sent' : 'Issue'}
        loading={pending}
        onConfirm={() => onSend(false)}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(open) => setConfirm(open ? 'delete' : null)}
        title={saved.id ? 'Delete this draft?' : 'Leave without saving?'}
        description={
          saved.id
            ? 'A draft has no number, so nothing is lost from the books.'
            : 'Nothing has been saved yet.'
        }
        confirmLabel={saved.id ? 'Delete draft' : 'Leave'}
        destructive
        loading={pending}
        onConfirm={onDelete}
      />
    </div>
  );
}
