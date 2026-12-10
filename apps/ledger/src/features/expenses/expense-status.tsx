/** Status pills for expenses (SPEC 4.8, 6): a word and an icon, never color alone. */
import { Ban, CheckCircle2, CornerUpLeft, CreditCard, FileText, Hourglass, Wallet } from 'lucide-react';
import { Badge, type BadgeTone } from '@/components/ui';
import { expenseShown, EXPENSE_SHOWN_WORDS, type ExpenseShown } from '@/lib/calc/expenses';
import type { ExpenseKind, ExpenseStatus } from '@/lib/ledger-enums';

const LOOK: Readonly<Record<ExpenseShown, { readonly tone: BadgeTone; readonly Icon: typeof FileText }>> = {
  draft: { tone: 'neutral', Icon: FileText },
  waiting: { tone: 'warning', Icon: Hourglass },
  rejected: { tone: 'danger', Icon: CornerUpLeft },
  approved: { tone: 'success', Icon: CheckCircle2 },
  to_pay_back: { tone: 'info', Icon: Wallet },
  paid_back: { tone: 'success', Icon: CheckCircle2 },
  void: { tone: 'neutral', Icon: Ban },
};

export function ExpenseStatusBadge({
  kind,
  status,
}: {
  readonly kind: ExpenseKind;
  readonly status: ExpenseStatus;
}) {
  const shown = expenseShown(kind, status);
  const look = LOOK[shown];
  return (
    <Badge tone={look.tone} icon={<look.Icon aria-hidden className="size-3" />}>
      {EXPENSE_SHOWN_WORDS[shown]}
    </Badge>
  );
}

/** "Company card" or "Own money": how the money was spent. */
export function ExpenseKindChip({ kind }: { readonly kind: ExpenseKind }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
      {kind === 'card' ? (
        <CreditCard aria-hidden className="size-3.5" />
      ) : (
        <Wallet aria-hidden className="size-3.5" />
      )}
      {kind === 'card' ? 'Company card' : 'Own money'}
    </span>
  );
}
