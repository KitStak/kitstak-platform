/** Status pills for invoices and credit notes: a word and an icon, never color alone (SPEC 6, 12). */
import { AlertTriangle, Ban, CheckCircle2, Circle, Clock, FileText, Send } from 'lucide-react';
import { LEDGER_STATUS_LABELS } from '@kitstak/ledger-bridge/types';
import { Badge, type BadgeTone } from '@/components/ui';
import type { InvoiceStatus } from '@/lib/ledger-enums';

const TONE: Readonly<Record<InvoiceStatus | 'overdue', BadgeTone>> = {
  draft: 'neutral',
  sent: 'info',
  partially_paid: 'info',
  paid: 'success',
  void: 'neutral',
  open: 'info',
  applied: 'success',
  overdue: 'warning',
};

const ICON = {
  draft: FileText,
  sent: Send,
  partially_paid: Clock,
  paid: CheckCircle2,
  void: Ban,
  open: Circle,
  applied: CheckCircle2,
  overdue: AlertTriangle,
} as const;

export function InvoiceStatusBadge({
  status,
  overdue = false,
}: {
  readonly status: InvoiceStatus;
  readonly overdue?: boolean;
}) {
  const shown = overdue ? 'overdue' : status;
  const Icon = ICON[shown];
  return (
    <Badge tone={TONE[shown]} icon={<Icon aria-hidden className="size-3" />}>
      {LEDGER_STATUS_LABELS[shown]}
    </Badge>
  );
}

const SOURCE_LABELS: Readonly<Record<string, string>> = {
  wms: 'WMS',
  pulse: 'Pulse',
  program: 'Program',
  recurring: 'Recurring',
  csv: 'Import',
  sample: 'Sample',
};

/** The source chip on a list row (SPEC 6): WMS, Pulse, Program, Recurring. Nothing for typed invoices. */
export function SourceChip({ source }: { readonly source: string }) {
  const label = SOURCE_LABELS[source];
  return label ? <Badge tone="outline">{label}</Badge> : null;
}

/** "12 days past due", "Due today", "Due in 3 days". */
export function dueWords(daysPastDue: number | null): string {
  if (daysPastDue === null) return '';
  if (daysPastDue > 0) return `${daysPastDue} ${daysPastDue === 1 ? 'day' : 'days'} past due`;
  if (daysPastDue === 0) return 'Due today';
  return `Due in ${-daysPastDue} ${daysPastDue === -1 ? 'day' : 'days'}`;
}
