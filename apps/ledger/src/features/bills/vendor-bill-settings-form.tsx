'use client';
/** A vendor's bill settings (SPEC 4.7.1): who approves their bills, and whether small bills from them approve on entry. */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Field, GridSelect, Switch, toast } from '@/components/ui';
import { saveVendorBillSettingsAction } from '@/server/actions/bills';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';

const NONE = '__none__';

export function VendorBillSettingsForm({
  vendorId,
  vendorName,
  defaultApproverId,
  autoApprove,
  approvers,
  autoApproveBelowCents,
  canChange,
  canTrust,
}: {
  readonly vendorId: string;
  readonly vendorName: string;
  readonly defaultApproverId: string | null;
  readonly autoApprove: boolean;
  readonly approvers: readonly { readonly userId: string; readonly name: string }[];
  readonly autoApproveBelowCents: string | null;
  readonly canChange: boolean;
  readonly canTrust: boolean;
}) {
  const router = useRouter();
  const [approver, setApprover] = useState(defaultApproverId ?? NONE);
  const [auto, setAuto] = useState(autoApprove);
  const [pending, start] = useTransition();
  const dirty = approver !== (defaultApproverId ?? NONE) || auto !== autoApprove;
  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      data-testid="vendor-bill-settings"
      onSubmit={(event) => {
        event.preventDefault();
        start(async () => {
          const result = await saveVendorBillSettingsAction({
            vendorId,
            defaultApproverId: approver === NONE ? null : approver,
            autoApprove: auto,
          });
          if (!result.ok) return void toast.error(result.error.message);
          toast.success('Saved');
          router.refresh();
        });
      }}
    >
      <Field
        label="Who approves their bills"
        hint="New bills from this vendor go to this person. You can pick someone else on any bill."
      >
        {({ inputId, describedBy }) => (
          <GridSelect
            id={inputId}
            aria-describedby={describedBy}
            value={approver}
            onValueChange={setApprover}
            disabled={!canChange}
            options={[
              { value: NONE, label: 'Pick on each bill' },
              ...approvers.map((row) => ({ value: row.userId, label: row.name })),
            ]}
            aria-label="Who approves their bills"
          />
        )}
      </Field>
      <div className="flex flex-col gap-1.5">
        <Switch
          checked={auto}
          onCheckedChange={(value) => setAuto(value === true)}
          disabled={!canTrust}
          label={`Approve small bills from ${vendorName} on entry`}
          description={
            autoApproveBelowCents
              ? `Bills under ${formatCents(autoApproveBelowCents)} approve as soon as they are saved. ${canTrust ? '' : 'Only an owner or admin changes this.'}`
              : 'Auto approval is off for the workspace. An owner or admin sets the amount in Settings, Approvals.'
          }
        />
        {!autoApproveBelowCents && canTrust ? (
          <a href={routes.settings('approvals')} className="text-xs text-fg-link underline">
            Open Settings, Approvals
          </a>
        ) : null}
      </div>
      {canChange ? (
        <div className="sm:col-span-2">
          <Button type="submit" size="sm" loading={pending} disabled={!dirty}>
            Save
          </Button>
        </div>
      ) : null}
    </form>
  );
}
