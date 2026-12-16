import { formatQty } from '@kitstak/programs-engine';
import { progress, type OrderQuantities } from '@/lib/production-progress';
import { cn } from '@/components/ui';

export function OrderProgress({
  order,
  large = false,
  compact = false,
}: {
  order: OrderQuantities;
  large?: boolean;
  compact?: boolean;
}) {
  const { total, label, percent } = progress(order);
  const text = formatQty(total) + ' of ' + formatQty(order.plannedQty);
  return (
    <span
      className={cn('flex min-w-0 flex-1 items-center gap-2 tabular-nums', large ? 'text-lg' : 'text-xs')}
      title={text}
    >
      <span
        role="progressbar"
        aria-label="Production progress"
        aria-valuetext={text}
        aria-valuenow={Math.min(percent, 100)}
        className={cn(
          'flex-1 overflow-hidden rounded-full bg-sunken',
          large ? 'h-4' : compact ? 'h-1' : 'h-2 min-w-8',
        )}
      >
        <span
          className="block h-full rounded-full"
          style={{ backgroundColor: 'var(--chart-1)', width: Math.min(percent, 100) + '%' }}
        />
      </span>
      {!compact && <strong className="shrink-0">{label}</strong>}
    </span>
  );
}
