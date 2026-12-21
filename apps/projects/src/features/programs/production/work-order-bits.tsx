'use client';
/** Small pieces shared by the overview and the Work orders page: the tone colors and a work order bar. */
import { cn, ProgressBar } from '@/components/ui';
import { WORK_ORDER_STATUS_LABELS, type WorkOrderRow, type WorkOrderTone } from '@/lib/work-orders';

const TONE_TEXT: Readonly<Record<WorkOrderTone, string>> = {
  risk: 'text-danger-text',
  behind: 'text-warning-text',
  good: 'text-success-text',
  idle: 'text-fg-muted',
};

const TONE_BAR: Readonly<Record<WorkOrderTone, 'danger' | 'warning' | 'success' | 'primary'>> = {
  risk: 'danger',
  behind: 'warning',
  good: 'success',
  idle: 'primary',
};

export function toneText(tone: WorkOrderTone): string {
  return TONE_TEXT[tone];
}

export function percentText(value: number): string {
  return `${Math.round(value * 10) / 10}%`;
}

type BarOrder = Pick<WorkOrderRow, 'number' | 'percent' | 'tone' | 'status'>;

/** A thin bar with the percent beside it, colored by how the work order is doing. */
export function WorkOrderBar({
  order,
  className,
}: {
  readonly order: BarOrder;
  readonly className?: string;
}) {
  return (
    <span className={cn('flex items-center gap-2', className)}>
      <ProgressBar
        size="sm"
        className="flex-1"
        tone={TONE_BAR[order.tone]}
        value={order.percent}
        label={`${order.number} progress`}
      />
      <span className={cn('w-12 shrink-0 text-right text-xs font-medium', toneText(order.tone))}>
        {percentText(order.percent)}
      </span>
    </span>
  );
}

export function StatusText({ order }: { readonly order: Pick<WorkOrderRow, 'status' | 'tone' | 'late'> }) {
  const label = WORK_ORDER_STATUS_LABELS[order.status];
  return (
    <span className={cn('font-medium', toneText(order.tone))}>
      {label}
      {order.late ? ' · Late' : ''}
    </span>
  );
}
