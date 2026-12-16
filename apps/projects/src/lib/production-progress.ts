import { fromScaled, quantityToScaled } from '@kitstak/programs-engine/money';

export interface OrderQuantities {
  readonly plannedQty: string;
  readonly priorQty?: string;
  readonly builtQty: string;
}

export function progress(order: OrderQuantities) {
  const planned = quantityToScaled(order.plannedQty);
  const completed = quantityToScaled(order.priorQty ?? '0') + quantityToScaled(order.builtQty);
  const percent =
    planned > BigInt(0) ? Number((completed * BigInt(1000) + planned / BigInt(2)) / planned) / 10 : 0;
  return {
    total: fromScaled(completed, 3),
    remaining: fromScaled(planned > completed ? planned - completed : BigInt(0), 3),
    percent,
    label: planned > BigInt(0) ? percent.toFixed(1) + '%' : 'N/A',
  };
}
