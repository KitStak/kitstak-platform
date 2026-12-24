'use client';
/**
 * Bank rules (SPEC 4.9, 5.6): "when the description contains X" fill in an account, a vendor and a
 * note on Create from this line. A rule never matches or records anything by itself.
 */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import {
  Button,
  Checkbox,
  Combobox,
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  IconButton,
  Input,
  toast,
} from '@/components/ui';
import { deleteBankRuleAction, saveBankRuleAction } from '@/server/actions/bank';
import type { BankAccountView } from '@/server/domain/bank-reads';

type Rule = BankAccountView['rules'][number];

export function RulesPanel({
  bankAccountId,
  rules,
  accounts,
  vendors,
}: {
  readonly bankAccountId: string;
  readonly rules: readonly Rule[];
  readonly accounts: readonly { readonly id: string; readonly label: string }[];
  readonly vendors: readonly { readonly id: string; readonly label: string }[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [removing, setRemoving] = useState<Rule | null>(null);
  const [pending, start] = useTransition();
  const remove = () =>
    start(async () => {
      if (!removing) return;
      const result = await deleteBankRuleAction({ id: removing.id });
      setRemoving(null);
      if (!result.ok) return void toast.error(result.error.message);
      toast.success('Rule removed');
      router.refresh();
    });
  return (
    <Panel
      title="Bank rules"
      action={
        <Button
          size="sm"
          variant="secondary"
          leadingIcon={<Plus aria-hidden />}
          onClick={() => setEditing('new')}
          data-testid="bank-rule-add"
        >
          Add a rule
        </Button>
      }
      bodyClassName={rules.length > 0 ? 'p-0' : undefined}
    >
      {rules.length === 0 ? (
        <p className="text-sm text-fg-secondary">
          A rule fills in Create from this line for lines the bank writes the same way every time, like
          &ldquo;MONTHLY SERVICE FEE&rdquo; to Bank and card fees. You still confirm each one.
        </p>
      ) : (
        <ul className="divide-y divide-border-subtle" data-testid="bank-rules">
          {rules.map((rule) => (
            <li
              key={rule.id}
              className={`flex items-center justify-between gap-3 px-4 py-2.5 text-sm ${rule.active ? '' : 'opacity-60'}`}
            >
              <span className="min-w-0">
                <span className="block text-fg">
                  When it says <strong>&ldquo;{rule.contains}&rdquo;</strong>:{' '}
                  {[rule.accountLabel, rule.vendorName].filter(Boolean).join(', ')}
                </span>
                <span className="block text-xs text-fg-muted">
                  {rule.forAll ? 'Every account' : 'This account only'}
                  {rule.memo ? `, note "${rule.memo}"` : ''}
                  {rule.active ? '' : ', turned off'}
                </span>
              </span>
              <span className="flex shrink-0 gap-1">
                <IconButton
                  label="Change rule"
                  icon={<Pencil aria-hidden />}
                  size="sm"
                  onClick={() => setEditing(rule)}
                />
                <IconButton
                  label="Remove rule"
                  icon={<Trash2 aria-hidden />}
                  size="sm"
                  onClick={() => setRemoving(rule)}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <RuleDialog
          bankAccountId={bankAccountId}
          rule={editing === 'new' ? null : editing}
          accounts={accounts}
          vendors={vendors}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title="Remove this rule?"
        description={`"${removing?.contains ?? ''}" stops filling in lines. Lines already recorded stay as they are.`}
        confirmLabel="Remove"
        destructive
        loading={pending}
        onConfirm={remove}
      />
    </Panel>
  );
}

function RuleDialog({
  bankAccountId,
  rule,
  accounts,
  vendors,
  onClose,
}: {
  readonly bankAccountId: string;
  readonly rule: Rule | null;
  readonly accounts: readonly { readonly id: string; readonly label: string }[];
  readonly vendors: readonly { readonly id: string; readonly label: string }[];
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const [contains, setContains] = useState(rule?.contains ?? '');
  const [accountId, setAccountId] = useState<string | null>(rule?.accountId ?? null);
  const [vendorId, setVendorId] = useState<string | null>(rule?.vendorId ?? null);
  const [memo, setMemo] = useState(rule?.memo ?? '');
  const [forAll, setForAll] = useState(rule?.forAll ?? false);
  const [active, setActive] = useState(rule?.active ?? true);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const result = await saveBankRuleAction({
        id: rule?.id ?? null,
        bankAccountId: forAll ? null : bankAccountId,
        contains,
        accountId,
        vendorId,
        memo: memo || null,
        active,
      });
      if (!result.ok) {
        setErrors(result.error.fields ?? {});
        return void toast.error(result.error.message);
      }
      toast.success(rule ? 'Rule saved' : 'Rule added');
      onClose();
      router.refresh();
    });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm">
        <DialogHeader
          title={rule ? 'Change the rule' : 'Add a rule'}
          description="When a bank line says these words, Create from this line is filled in for you."
        />
        <DialogBody className="flex flex-col gap-4">
          <Field
            label="The description contains"
            required
            error={errors.contains}
            hint="Not case sensitive. At least 3 letters."
          >
            {({ inputId, describedBy }) => (
              <Input
                id={inputId}
                aria-describedby={describedBy}
                value={contains}
                onChange={(event) => setContains(event.target.value)}
                placeholder="SERVICE FEE"
                maxLength={120}
                autoFocus
              />
            )}
          </Field>
          <Field label="Account" error={errors.accountId}>
            {({ inputId }) => (
              <Combobox
                id={inputId}
                value={accountId}
                onValueChange={setAccountId}
                options={accounts.map((row) => ({ value: row.id, label: row.label }))}
                placeholder="Pick an account"
                searchPlaceholder="Search accounts"
                emptyMessage="No account by that name."
                aria-label="Account"
              />
            )}
          </Field>
          <Field label="Vendor" hint="Optional. For money out to a vendor with bills.">
            {({ inputId }) => (
              <Combobox
                id={inputId}
                value={vendorId}
                onValueChange={setVendorId}
                options={vendors.map((row) => ({ value: row.id, label: row.label }))}
                placeholder={(vendorId && rule?.vendorName) || 'No vendor'}
                searchPlaceholder="Search vendors"
                emptyMessage="No vendor by that name."
                aria-label="Vendor"
              />
            )}
          </Field>
          <Field label="Note">
            {({ inputId }) => (
              <Input
                id={inputId}
                value={memo}
                onChange={(event) => setMemo(event.target.value)}
                maxLength={500}
                placeholder="Monthly bank fee"
              />
            )}
          </Field>
          <label className="flex items-center gap-2 text-sm text-fg">
            <Checkbox
              checked={forAll}
              onCheckedChange={(value) => setForAll(value === true)}
              aria-label="Use it for every account"
            />
            Use it for every bank and card account
          </label>
          <label className="flex items-center gap-2 text-sm text-fg">
            <Checkbox
              checked={active}
              onCheckedChange={(value) => setActive(value === true)}
              aria-label="Rule is on"
            />
            Rule is on
          </label>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={save}
            loading={pending}
            disabled={contains.trim().length < 3 || (!accountId && !vendorId)}
          >
            {rule ? 'Save rule' : 'Add rule'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
