'use client';
/**
 * Enter a bill (SPEC 6 `/bills/new`, `/bills/[ref]` for a draft): the photo or PDF on the left, the
 * vendor, dates and lines on the right. One clear main action: "Send for approval" (or "Approve on
 * entry" words when the auto approve rule will). "Save draft" keeps it to finish later. A look alike
 * bill asks first: "This looks like BILL-1043 from Nov 3. Add it anyway?"
 */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { PackageSearch, Plus, Trash2, X } from 'lucide-react';
import {
  Button,
  Combobox,
  ConfirmDialog,
  Field,
  GridSelect,
  IconButton,
  Input,
  IsoDatePicker,
  Textarea,
  ToggleGroup,
  toast,
} from '@/components/ui';
import { Panel } from '@/components/layout/page';
import { createBillAction, updateBillAction } from '@/server/actions/bills';
import type { AttachmentRow } from '@/server/domain/attachments';
import type { BillDetail, BillFormData } from '@/server/domain/bill-reads';
import type { PoLineOption } from '@/server/domain/wms-purchase-orders';
import { billLineAmount, autoApproves } from '@/lib/calc/bills';
import { dueDateFor } from '@/lib/calc/terms';
import { formatIsoDate } from '@/lib/dates';
import { centsToInput, formatCents, parseMoney } from '@/lib/money';
import { routes } from '@/lib/routes';
import { BillFiles } from './bill-files';
import { PoLinePicker } from './po-line-picker';

interface EditorLine {
  readonly key: string;
  readonly description: string;
  readonly accountId: string | null;
  readonly byQuantity: boolean;
  readonly quantity: string;
  readonly unitPrice: string;
  readonly amount: string;
  readonly customerId: string | null;
  readonly po: { readonly id: string; readonly code: string; readonly label: string } | null;
}

let counter = 0;
const nextKey = () => `l${(counter += 1)}`;
const NONE = '__none__';

const blank = (accountId: string | null): EditorLine => ({
  key: nextKey(),
  description: '',
  accountId,
  byQuantity: false,
  quantity: '',
  unitPrice: '',
  amount: '',
  customerId: null,
  po: null,
});

function lineCents(line: EditorLine): bigint | null {
  if (line.byQuantity)
    return billLineAmount({
      quantity: line.quantity.replace(/,/g, ''),
      unitPrice: line.unitPrice.replace(/,/g, ''),
      amountCents: null,
    });
  return line.amount.trim() === '' ? null : parseMoney(line.amount);
}

function fromDetail(detail: BillDetail): EditorLine[] {
  return detail.lines.map((line) => ({
    key: nextKey(),
    description: line.description,
    accountId: line.accountId,
    byQuantity: line.quantity !== null && line.unitPrice !== null,
    quantity: line.quantity ?? '',
    unitPrice: line.unitPrice ?? '',
    amount: line.quantity !== null && line.unitPrice !== null ? '' : centsToInput(line.amountCents),
    customerId: line.customerId,
    po: line.wmsPoLineId
      ? { id: line.wmsPoLineId, code: line.wmsPoCode ?? 'PO', label: line.wmsPoCode ?? 'Purchase order line' }
      : null,
  }));
}

export function BillEditor({
  data,
  existing,
  initialVendorId,
}: {
  readonly data: BillFormData;
  readonly existing: BillDetail | null;
  readonly initialVendorId: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [kind, setKind] = useState<'bill' | 'vendor_credit'>(existing?.kind ?? 'bill');
  const [vendorId, setVendorId] = useState<string | null>(existing?.vendor.id ?? initialVendorId);
  const vendor = data.vendors.find((row) => row.id === vendorId) ?? null;
  const defaultTerms = data.terms.find((row) => row.isDefault)?.id ?? null;
  const [vendorRef, setVendorRef] = useState(existing?.vendorRef ?? '');
  const [billDate, setBillDate] = useState(existing?.billDate ?? data.today);
  const [termsId, setTermsId] = useState<string | null>(existing?.termsId ?? vendor?.termsId ?? defaultTerms);
  const [typedDue, setTypedDue] = useState<string | null>(existing?.dueDate ?? null);
  const [memo, setMemo] = useState(existing?.memo ?? '');
  const [weekStart, setWeekStart] = useState<string | null>(existing?.agencyWeekStart ?? null);
  const [hours, setHours] = useState(existing?.billedHours ?? '');
  const [lines, setLines] = useState<EditorLine[]>(() =>
    existing ? fromDetail(existing) : [blank(vendor?.defaultAccountId ?? null)],
  );
  const [files, setFiles] = useState<readonly AttachmentRow[]>(existing?.files ?? []);
  const [approverId, setApproverId] = useState<string | null>(
    existing?.approval.approverId ?? vendor?.defaultApproverId ?? null,
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [duplicate, setDuplicate] = useState<{ message: string; submit: boolean } | null>(null);
  const [picking, setPicking] = useState<number | null>(null);

  const terms = data.terms.find((row) => row.id === termsId) ?? null;
  const dueDate = dueDateFor(
    terms ? { kind: terms.kind, days: terms.days, dayOfMonth: terms.dayOfMonth } : null,
    billDate,
    typedDue,
  );
  const total = useMemo(
    () => lines.reduce((sum, line) => sum + (lineCents(line) ?? BigInt(0)), BigInt(0)),
    [lines],
  );
  const willAutoApprove = autoApproves({
    kind,
    totalCents: total,
    limitCents: data.autoApproveBelowCents ? BigInt(data.autoApproveBelowCents) : null,
    vendorAutoApprove: vendor?.autoApprove ?? false,
  });
  const isAgency = vendor?.kinds.includes('temp_agency') ?? false;

  const pickVendor = (id: string | null) => {
    setVendorId(id);
    const next = data.vendors.find((row) => row.id === id);
    if (!next) return;
    if (next.termsId) setTermsId(next.termsId);
    if (next.defaultApproverId) setApproverId(next.defaultApproverId);
    if (next.defaultAccountId)
      setLines((current) =>
        current.map((line) => (line.accountId ? line : { ...line, accountId: next.defaultAccountId })),
      );
  };

  const set = (index: number, patch: Partial<EditorLine>) =>
    setLines((current) => current.map((line, at) => (at === index ? { ...line, ...patch } : line)));

  const check = (submit: boolean): boolean => {
    const next: Record<string, string> = {};
    if (!vendorId) next.vendorId = 'Pick the vendor who sent the bill.';
    if (lines.length === 0) next.lines = 'Add a line.';
    lines.forEach((line, index) => {
      if (!line.accountId) next[`lines.${index}.accountId`] = 'Pick what it was for.';
      if (lineCents(line) === null)
        next[`lines.${index}.amount`] = line.byQuantity
          ? 'Type a quantity and a price.'
          : 'Type an amount, like 125.00.';
    });
    if (total < BigInt(0)) next.lines = 'The lines add up to less than zero.';
    if (submit && !willAutoApprove && !approverId) next.approverId = 'Pick who approves it.';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const save = (submit: boolean, allowDuplicate = false) => {
    if (!check(submit)) {
      toast.error('Some fields need another look.');
      return;
    }
    startTransition(async () => {
      const payload = {
        kind,
        vendorId: vendorId!,
        vendorRef,
        billDate,
        dueDate: typedDue,
        termsId,
        memo,
        agencyWeekStart: isAgency ? weekStart : null,
        billedHours: isAgency ? hours : null,
        attachmentIds: files.map((file) => file.id),
        allowDuplicate,
        submit,
        approverId,
        lines: lines.map((line) => ({
          description: line.description,
          accountId: line.accountId ?? '',
          quantity: line.byQuantity ? line.quantity : null,
          unitPrice: line.byQuantity ? line.unitPrice : null,
          amount: line.byQuantity ? '' : line.amount,
          customerId: line.customerId,
          wmsPoLineId: line.po?.id ?? null,
          wmsPoCode: line.po?.code ?? null,
        })),
      };
      const result = existing
        ? await updateBillAction({ ...payload, id: existing.id, version: existing.version })
        : await createBillAction(payload);
      if (!result.ok) {
        if (result.error.code === 'CONFLICT' && result.error.fields?.duplicate) {
          setDuplicate({ message: result.error.message, submit });
          return;
        }
        setErrors(result.error.fields ?? {});
        toast.error(result.error.message);
        return;
      }
      setDuplicate(null);
      const saved = result.data;
      toast.success(
        saved.autoApproved
          ? `${saved.number} approved on entry`
          : submit
            ? `${saved.number} sent for approval`
            : `${saved.number} saved as a draft`,
      );
      router.push(routes.bills() + `/${encodeURIComponent(saved.number || saved.id)}`);
      router.refresh();
    });
  };

  const accountOptions = data.accounts.map((row) => ({
    value: row.id,
    label: row.label,
    description: row.group,
  }));
  const customerOptions = [
    { value: NONE, label: 'No client' },
    ...data.customers.map((row) => ({ value: row.id, label: row.name })),
  ];
  const noun = kind === 'bill' ? 'bill' : 'vendor credit';

  return (
    <form
      className="grid gap-4 lg:grid-cols-[minmax(280px,420px)_minmax(0,1fr)]"
      data-testid="bill-editor"
      onSubmit={(event) => {
        event.preventDefault();
        save(true);
      }}
    >
      <div className="flex flex-col gap-4 lg:sticky lg:top-4 lg:self-start">
        <Panel title="The paper bill">
          <BillFiles billId={existing?.id ?? null} files={files} onChange={setFiles} canChange />
        </Panel>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        {existing?.approval.sentBack ? (
          <div
            role="status"
            className="rounded-lg border border-danger/40 bg-danger-subtle px-4 py-3 text-sm text-danger-text"
          >
            <strong>
              Sent back{existing.approval.sentBack.byName ? ` by ${existing.approval.sentBack.byName}` : ''}:
            </strong>{' '}
            {existing.approval.sentBack.note}
          </div>
        ) : null}
        <Panel title="Who sent it">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <ToggleGroup
                label="What is it"
                value={kind}
                onValueChange={(value) => setKind(value)}
                options={[
                  { value: 'bill', label: 'A bill to pay' },
                  { value: 'vendor_credit', label: 'A credit from the vendor', disabled: Boolean(existing) },
                ]}
              />
            </div>
            <Field
              label="Vendor"
              required
              error={errors.vendorId}
              hint={data.vendors.length === 0 ? 'Add your vendors on the Vendors page first.' : undefined}
            >
              {({ inputId, invalid }) => (
                <Combobox
                  id={inputId}
                  invalid={invalid}
                  value={vendorId}
                  onValueChange={pickVendor}
                  placeholder="Pick a vendor"
                  searchPlaceholder="Search vendors"
                  emptyMessage="No vendor by that name. Add it on the Vendors page."
                  options={data.vendors.map((row) => ({ value: row.id, label: row.name }))}
                  aria-label="Vendor"
                />
              )}
            </Field>
            <Field
              label={`Their ${noun} number`}
              hint="As printed on it. Ledger warns if you enter the same one twice."
            >
              {({ inputId, describedBy }) => (
                <Input
                  id={inputId}
                  aria-describedby={describedBy}
                  value={vendorRef}
                  onChange={(event) => setVendorRef(event.target.value)}
                  maxLength={80}
                  data-testid="bill-vendor-ref"
                />
              )}
            </Field>
            <Field label="Date on the bill" required>
              {({ inputId }) => (
                <IsoDatePicker
                  id={inputId}
                  value={billDate}
                  onChange={(value) => value && setBillDate(value)}
                />
              )}
            </Field>
            {kind === 'bill' ? (
              <Field label="Terms" hint={`Due ${formatIsoDate(dueDate)}.`}>
                {({ inputId, describedBy }) => (
                  <GridSelect
                    id={inputId}
                    aria-describedby={describedBy}
                    value={termsId ?? NONE}
                    onValueChange={(value) => {
                      setTermsId(value === NONE ? null : value);
                      setTypedDue(null);
                    }}
                    options={[
                      { value: NONE, label: 'Due on the bill date' },
                      ...data.terms.map((row) => ({ value: row.id, label: row.name })),
                    ]}
                    aria-label="Terms"
                  />
                )}
              </Field>
            ) : null}
            {kind === 'bill' ? (
              <Field label="Due date" hint="Leave it to the terms, or pick the date printed on the bill.">
                {({ inputId, describedBy }) => (
                  <IsoDatePicker
                    id={inputId}
                    aria-describedby={describedBy}
                    value={typedDue}
                    min={billDate}
                    onChange={setTypedDue}
                  />
                )}
              </Field>
            ) : null}
            {isAgency && kind === 'bill' ? (
              <>
                <Field
                  label="Week the hours are for"
                  hint="Ledger checks the billed hours against Crew for this week."
                >
                  {({ inputId, describedBy }) => (
                    <IsoDatePicker
                      id={inputId}
                      aria-describedby={describedBy}
                      value={weekStart}
                      onChange={setWeekStart}
                    />
                  )}
                </Field>
                <Field label="Hours billed" hint="As printed on the bill, like 412.00.">
                  {({ inputId, describedBy }) => (
                    <Input
                      id={inputId}
                      aria-describedby={describedBy}
                      inputMode="decimal"
                      value={hours}
                      onChange={(event) => setHours(event.target.value)}
                      className="text-right tabular-nums"
                    />
                  )}
                </Field>
              </>
            ) : null}
          </div>
        </Panel>

        <Panel title="What it is for" bodyClassName="p-0">
          <ul className="divide-y divide-border-subtle" data-testid="bill-lines">
            {lines.map((line, index) => {
              const cents = lineCents(line);
              const amountError = errors[`lines.${index}.amount`];
              return (
                <li
                  key={line.key}
                  className="grid gap-3 p-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.9fr)_auto]"
                  data-testid="bill-line"
                >
                  <Field label="Description">
                    {({ inputId }) => (
                      <Input
                        id={inputId}
                        value={line.description}
                        onChange={(event) => set(index, { description: event.target.value })}
                        placeholder="Shipping boxes, 12 by 12"
                        maxLength={500}
                        data-testid={`bill-line-${index}-description`}
                      />
                    )}
                  </Field>
                  <Field label="Account" required error={errors[`lines.${index}.accountId`]}>
                    {({ inputId, invalid }) => (
                      <Combobox
                        id={inputId}
                        invalid={invalid}
                        value={line.accountId}
                        onValueChange={(value) => set(index, { accountId: value })}
                        placeholder="What it was for"
                        searchPlaceholder="Search accounts"
                        emptyMessage="No account by that name."
                        options={accountOptions}
                        aria-label={`Line ${index + 1} account`}
                      />
                    )}
                  </Field>
                  {line.byQuantity ? (
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="Quantity" error={amountError}>
                        {({ inputId, invalid }) => (
                          <Input
                            id={inputId}
                            invalid={invalid}
                            inputMode="decimal"
                            value={line.quantity}
                            onChange={(event) => set(index, { quantity: event.target.value })}
                            className="text-right tabular-nums"
                            data-testid={`bill-line-${index}-quantity`}
                          />
                        )}
                      </Field>
                      <Field label="Price each">
                        {({ inputId }) => (
                          <Input
                            id={inputId}
                            inputMode="decimal"
                            value={line.unitPrice}
                            onChange={(event) => set(index, { unitPrice: event.target.value })}
                            className="text-right tabular-nums"
                            data-testid={`bill-line-${index}-price`}
                          />
                        )}
                      </Field>
                    </div>
                  ) : (
                    <Field label="Amount" required error={amountError}>
                      {({ inputId, invalid }) => (
                        <Input
                          id={inputId}
                          invalid={invalid}
                          inputMode="decimal"
                          value={line.amount}
                          onChange={(event) => set(index, { amount: event.target.value })}
                          placeholder="0.00"
                          className="text-right tabular-nums"
                          data-testid={`bill-line-${index}-amount`}
                        />
                      )}
                    </Field>
                  )}
                  <div className="flex items-end justify-end">
                    <IconButton
                      label={`Remove line ${index + 1}`}
                      icon={<Trash2 aria-hidden />}
                      onClick={() => setLines((current) => current.filter((_, at) => at !== index))}
                      disabled={lines.length === 1}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs md:col-span-4">
                    <button
                      type="button"
                      className="text-fg-link underline"
                      onClick={() => set(index, { byQuantity: !line.byQuantity })}
                    >
                      {line.byQuantity ? 'Type one amount instead' : 'Use quantity and price'}
                    </button>
                    <span className="flex min-w-[200px] items-center gap-2">
                      <span className="text-fg-muted">Client</span>
                      <GridSelect
                        size="sm"
                        value={line.customerId ?? NONE}
                        onValueChange={(value) => set(index, { customerId: value === NONE ? null : value })}
                        options={customerOptions}
                        aria-label={`Line ${index + 1} client`}
                      />
                    </span>
                    {data.wmsConnected ? (
                      line.po ? (
                        <span className="inline-flex items-center gap-1 rounded-md border border-border-subtle px-2 py-0.5 text-fg">
                          <PackageSearch aria-hidden className="size-3.5" /> {line.po.label}
                          <button
                            type="button"
                            aria-label="Remove the purchase order match"
                            onClick={() => set(index, { po: null })}
                            className="text-fg-muted hover:text-fg"
                          >
                            <X aria-hidden className="size-3.5" />
                          </button>
                        </span>
                      ) : data.wmsCanMatch ? (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 text-fg-link underline"
                          onClick={() => setPicking(index)}
                        >
                          <PackageSearch aria-hidden className="size-3.5" /> Match to a purchase order
                        </button>
                      ) : null
                    ) : null}
                    <span className="ml-auto font-medium text-fg tabular-nums">
                      {cents === null ? 'Needs an amount' : formatCents(cents)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="flex items-center justify-between gap-3 border-t border-border-subtle p-4">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              leadingIcon={<Plus aria-hidden />}
              onClick={() => setLines((current) => [...current, blank(vendor?.defaultAccountId ?? null)])}
              data-testid="bill-add-line"
            >
              Add a line
            </Button>
            <p className="text-base font-semibold text-fg tabular-nums" data-testid="bill-total">
              Total {formatCents(total)}
            </p>
          </div>
          {errors.lines ? (
            <p className="px-4 pb-3 text-xs font-medium text-danger-text" role="alert">
              {errors.lines}
            </p>
          ) : null}
        </Panel>

        <Panel title="Note">
          <Field label="Note for your team" hint="Optional. The approver sees it.">
            {({ inputId, describedBy }) => (
              <Textarea
                id={inputId}
                aria-describedby={describedBy}
                value={memo}
                onChange={(event) => setMemo(event.target.value)}
                rows={2}
              />
            )}
          </Field>
        </Panel>

        <Panel title="Approval">
          <div className="flex flex-col gap-4">
            {willAutoApprove ? (
              <p className="text-sm text-fg-secondary" data-testid="auto-approve-note">
                {vendor?.name} is trusted for auto approval and this {noun} is under{' '}
                {formatCents(data.autoApproveBelowCents ?? '0')}, so it is approved as soon as you save it.
              </p>
            ) : (
              <Field label="Who approves it" required error={errors.approverId} hint={data.ruleWords}>
                {({ inputId, describedBy, invalid }) => (
                  <GridSelect
                    id={inputId}
                    invalid={invalid}
                    aria-describedby={describedBy}
                    value={approverId ?? undefined}
                    onValueChange={setApproverId}
                    placeholder="Pick an approver"
                    options={data.approvers.map((row) => ({ value: row.userId, label: row.name }))}
                    aria-label="Who approves it"
                  />
                )}
              </Field>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-fg-secondary">
                {kind === 'bill' ? `Due ${formatIsoDate(dueDate)}` : `Dated ${formatIsoDate(billDate)}`} ·
                Total <strong className="text-fg tabular-nums">{formatCents(total)}</strong>
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    router.push(
                      existing
                        ? routes.bills() + `/${encodeURIComponent(existing.number ?? existing.id)}`
                        : routes.bills(),
                    )
                  }
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => save(false)}
                  loading={pending}
                  data-testid="bill-save-draft"
                >
                  Save draft
                </Button>
                <Button type="submit" loading={pending} data-testid="bill-submit">
                  {willAutoApprove ? `Save and approve` : 'Send for approval'}
                </Button>
              </div>
            </div>
          </div>
        </Panel>
      </div>

      <ConfirmDialog
        open={duplicate !== null}
        onOpenChange={(open) => !open && setDuplicate(null)}
        title="Is this the same bill?"
        description={duplicate?.message}
        confirmLabel="Add it anyway"
        loading={pending}
        onConfirm={() => duplicate && save(duplicate.submit, true)}
      />
      <PoLinePicker
        open={picking !== null}
        onOpenChange={(open) => !open && setPicking(null)}
        onPick={(option: PoLineOption) => {
          if (picking === null) return;
          const current = lines[picking];
          set(picking, {
            po: { id: option.id, code: option.poCode, label: `${option.poCode} ${option.sku ?? ''}`.trim() },
            description: current?.description || `${option.productName ?? option.sku ?? 'Item'}`,
            byQuantity: true,
            quantity: current?.byQuantity && current.quantity ? current.quantity : String(option.receivedQty),
            unitPrice:
              current?.byQuantity && current.unitPrice
                ? current.unitPrice
                : option.unitCostCents
                  ? centsToInput(option.unitCostCents)
                  : '',
          });
          setPicking(null);
        }}
      />
    </form>
  );
}
