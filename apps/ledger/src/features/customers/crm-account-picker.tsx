'use client';
/** "Add from CRM" on the customer list (SPEC 9.6): pick a CRM account that is not a customer yet. */
import { Building2 } from 'lucide-react';
import { addCustomerFromCrmAction } from '@/server/actions/parties';
import { FormDialog, outcomeOf, str } from '@/features/setup/form-dialog';

export interface CrmAccountOption {
  readonly itemId: string;
  readonly name: string;
  readonly billingEmail: string | null;
  readonly termsText: string | null;
}

function labelOf(account: CrmAccountOption): string {
  const extra = [account.billingEmail, account.termsText].filter(Boolean).join(', ');
  return extra ? `${account.name} (${extra})` : account.name;
}

export function CrmAccountPicker({ accounts }: { readonly accounts: readonly CrmAccountOption[] }) {
  return (
    <FormDialog
      title="Add a customer from CRM"
      description="Pick a CRM account. Ledger brings in its name, invoice email and terms, and links the two, so the CRM shows what the customer owes."
      triggerLabel="Add from CRM"
      triggerVariant="secondary"
      triggerIcon={<Building2 aria-hidden className="size-4" />}
      submitLabel="Add customer"
      successMessage="Customer added from CRM"
      fields={[
        {
          kind: 'select',
          name: 'itemId',
          label: 'CRM account',
          required: true,
          options: accounts.map((account) => ({ value: account.itemId, label: labelOf(account) })),
        },
        {
          kind: 'text',
          name: 'code',
          label: 'Customer code',
          hint: 'Leave it empty and Ledger makes one from the name.',
        },
      ]}
      initial={{ itemId: '', code: '' }}
      testId="crm-account-picker"
      onSubmit={async (values) =>
        outcomeOf(
          await addCustomerFromCrmAction({
            itemId: str(values, 'itemId'),
            code: str(values, 'code') || null,
          }),
        )
      }
    />
  );
}
