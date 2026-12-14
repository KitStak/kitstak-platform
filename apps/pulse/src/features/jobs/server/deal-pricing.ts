import type { CrmDealFacts } from '@kitstak/db/crm-deal-facts';

export function dealPricing(
  fact: Pick<CrmDealFacts, 'won' | 'currency' | 'valueCents' | 'rates'> | undefined,
  currency: string | null,
) {
  if (!currency || !fact?.won || (fact.currency && fact.currency !== currency)) return { valueCents: null };
  const cents = Number(fact.valueCents);
  return {
    valueCents: fact.valueCents != null && Number.isSafeInteger(cents) ? cents : null,
    ...(fact.rates.unitPrice ? { unitPrice: fact.rates.unitPrice } : {}),
  };
}
