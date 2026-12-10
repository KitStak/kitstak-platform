'use client';
/**
 * Settings, Approvals (SPEC 3.3, 4.7, 6): keep entering, approving and paying apart, approve small
 * bills from trusted vendors on entry, the write off limit, and how far a bill may go above the
 * purchase order or the hours Crew recorded before Ledger warns, and from what amount an expense
 * needs a receipt, and what the shop pays per mile driven for work.
 */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Button, Field, Input, Switch, toast } from '@/components/ui';
import { saveApprovalSettingsAction } from '@/server/actions/bills';
import type { ApprovalSettings } from '@/server/domain/bill-settings';
import { centsToInput } from '@/lib/money';
import { routes } from '@/lib/routes';

export function ApprovalsEditor({
  settings,
  canManage,
}: {
  readonly settings: ApprovalSettings;
  readonly canManage: boolean;
}) {
  const router = useRouter();
  const [separate, setSeparate] = useState(settings.separateApproval);
  const [auto, setAuto] = useState(
    settings.autoApproveBelowCents ? centsToInput(settings.autoApproveBelowCents) : '',
  );
  const [limit, setLimit] = useState(centsToInput(settings.writeOffLimitCents));
  const [percent, setPercent] = useState((settings.priceToleranceBp / 100).toString());
  const [hours, setHours] = useState(settings.agencyHoursTolerance);
  const [receipt, setReceipt] = useState(centsToInput(settings.receiptLimitCents));
  const [mileageRate, setMileageRate] = useState(Number(settings.mileageRate).toString());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  return (
    <form
      className="flex flex-col gap-6"
      data-testid="approvals-editor"
      onSubmit={(event) => {
        event.preventDefault();
        start(async () => {
          const result = await saveApprovalSettingsAction({
            separateApproval: separate,
            autoApproveBelow: auto,
            writeOffLimit: limit,
            pricePercent: percent,
            agencyHoursTolerance: hours,
            receiptLimit: receipt,
            mileageRate,
          });
          if (!result.ok) {
            setErrors(result.error.fields ?? {});
            toast.error(result.error.message);
            return;
          }
          setErrors({});
          toast.success('Approvals saved');
          router.refresh();
        });
      }}
    >
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-fg">Who approves</h3>
        <p className="text-sm text-fg-secondary" data-testid="approval-rule-words">
          {settings.ruleWords}
        </p>
        <p className="text-sm text-fg-secondary">
          {settings.approvers.length === 0
            ? 'Nobody can approve bills yet.'
            : `Can approve bills: ${settings.approvers.map((row) => row.name).join(', ')}.`}{' '}
          <Link href={routes.settings('people')} className="text-fg-link underline">
            Change roles
          </Link>
        </p>
        <Switch
          checked={separate}
          onCheckedChange={(value) => setSeparate(value === true)}
          disabled={!canManage}
          label="Keep entering, approving and paying apart"
          description="When two or more people can approve bills, the person who enters a bill never approves it, and the person who approves it never records its payment. With one approver this is off on its own."
        />
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Approve bills on entry when under"
          error={errors.autoApproveBelow}
          hint={`Only for vendors you trust, set on each vendor's page. Empty turns it off.${settings.autoApproveVendors.length > 0 ? ` Trusted now: ${settings.autoApproveVendors.map((row) => row.name).join(', ')}.` : ''}`}
        >
          {({ inputId, describedBy, invalid }) => (
            <Input
              id={inputId}
              aria-describedby={describedBy}
              invalid={invalid}
              inputMode="decimal"
              value={auto}
              onChange={(event) => setAuto(event.target.value)}
              placeholder="Off"
              disabled={!canManage}
              className="text-right tabular-nums"
            />
          )}
        </Field>
        <Field
          label="Write offs above this need an owner or admin"
          error={errors.writeOffLimit}
          hint="A bookkeeper can write off less on their own."
        >
          {({ inputId, describedBy, invalid }) => (
            <Input
              id={inputId}
              aria-describedby={describedBy}
              invalid={invalid}
              inputMode="decimal"
              value={limit}
              onChange={(event) => setLimit(event.target.value)}
              disabled={!canManage}
              className="text-right tabular-nums"
            />
          )}
        </Field>
        <Field
          label="Warn when a bill's price is this far above the purchase order (%)"
          error={errors.pricePercent ?? errors.priceTolerance}
          hint="Used when a bill line is matched to a warehouse purchase order. 2 means 2%."
        >
          {({ inputId, describedBy, invalid }) => (
            <Input
              id={inputId}
              aria-describedby={describedBy}
              invalid={invalid}
              inputMode="decimal"
              value={percent}
              onChange={(event) => setPercent(event.target.value)}
              disabled={!canManage}
              className="text-right tabular-nums"
            />
          )}
        </Field>
        <Field
          label="Warn when agency hours differ by more than"
          error={errors.agencyHoursTolerance}
          hint="Hours between a temp agency bill and the hours Crew approved."
        >
          {({ inputId, describedBy, invalid }) => (
            <Input
              id={inputId}
              aria-describedby={describedBy}
              invalid={invalid}
              inputMode="decimal"
              value={hours}
              onChange={(event) => setHours(event.target.value)}
              disabled={!canManage}
              className="text-right tabular-nums"
            />
          )}
        </Field>
        <Field
          label="Expenses of this much or more need a receipt"
          error={errors.receiptLimit}
          hint="Smaller expenses, like parking, can be sent without a photo. 0 means every expense needs one."
        >
          {({ inputId, describedBy, invalid }) => (
            <Input
              id={inputId}
              aria-describedby={describedBy}
              invalid={invalid}
              inputMode="decimal"
              value={receipt}
              onChange={(event) => setReceipt(event.target.value)}
              disabled={!canManage}
              className="text-right tabular-nums"
              data-testid="receipt-limit"
            />
          )}
        </Field>
        <Field
          label="Pay people this much per mile they drive for work"
          error={errors.mileageRate}
          hint="Used for Miles I drove on a new expense. Mileage already sent keeps the rate it was saved at."
        >
          {({ inputId, describedBy, invalid }) => (
            <Input
              id={inputId}
              aria-describedby={describedBy}
              invalid={invalid}
              inputMode="decimal"
              value={mileageRate}
              onChange={(event) => setMileageRate(event.target.value)}
              disabled={!canManage}
              className="text-right tabular-nums"
              data-testid="mileage-rate"
            />
          )}
        </Field>
      </section>
      {canManage ? (
        <div>
          <Button type="submit" loading={pending} data-testid="approvals-save">
            Save approvals
          </Button>
        </div>
      ) : (
        <p className="text-sm text-fg-muted">Only an owner or admin changes these.</p>
      )}
    </form>
  );
}
