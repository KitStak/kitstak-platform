/** The action input for a suggestion's choice (pure, safe in client components). */
import type { MatchChoiceDto } from '@/server/domain/bank-reads';
import { centsToInput } from '@/lib/money';

export function choiceInput(choice: MatchChoiceDto) {
  if (choice.kind === 'payments')
    return {
      kind: 'payments' as const,
      paymentIds: [...choice.paymentIds],
      fee: centsToInput(choice.feeCents),
      feeAccountId: null,
    };
  if (choice.kind === 'records')
    return { kind: 'records' as const, items: choice.items.map((item) => ({ ...item })) };
  return { kind: 'transfer_pair' as const, otherLineId: choice.otherLineId };
}
