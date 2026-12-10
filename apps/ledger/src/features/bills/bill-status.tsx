/** Status pills and flags for bills (SPEC 4.7.1, 6): a word and an icon, never color alone. */
import {
  AlertTriangle,
  Ban,
  CalendarClock,
  CheckCircle2,
  CornerUpLeft,
  FileText,
  Hourglass,
  PackageSearch,
  Clock3,
} from 'lucide-react';
import { Badge, type BadgeTone } from '@/components/ui';
import type { BillStatus } from '@/lib/ledger-enums';

type Shown = BillStatus | 'waiting' | 'sent_back' | 'overdue' | 'part_paid' | 'credit_open' | 'credit_used';

const LOOK: Readonly<
  Record<Shown, { readonly label: string; readonly tone: BadgeTone; readonly Icon: typeof FileText }>
> = {
  draft: { label: 'Draft', tone: 'neutral', Icon: FileText },
  waiting: { label: 'Waiting for approval', tone: 'warning', Icon: Hourglass },
  sent_back: { label: 'Sent back', tone: 'danger', Icon: CornerUpLeft },
  approved: { label: 'To pay', tone: 'info', Icon: CheckCircle2 },
  scheduled: { label: 'Scheduled', tone: 'info', Icon: CalendarClock },
  part_paid: { label: 'Part paid', tone: 'info', Icon: Clock3 },
  overdue: { label: 'Past due', tone: 'warning', Icon: AlertTriangle },
  paid: { label: 'Paid', tone: 'success', Icon: CheckCircle2 },
  void: { label: 'Void', tone: 'neutral', Icon: Ban },
  credit_open: { label: 'Credit to use', tone: 'info', Icon: CheckCircle2 },
  credit_used: { label: 'Credit used', tone: 'success', Icon: CheckCircle2 },
};

export interface BillStatusFacts {
  readonly kind: 'bill' | 'vendor_credit';
  readonly status: BillStatus;
  readonly waiting?: boolean;
  readonly sentBack?: boolean;
  readonly daysPastDue?: number | null;
  readonly paidCents?: string;
}

/** What a person should read for a bill's state. */
export function billShown(facts: BillStatusFacts): Shown {
  if (facts.kind === 'vendor_credit' && facts.status !== 'draft' && facts.status !== 'void')
    return facts.status === 'paid' ? 'credit_used' : 'credit_open';
  if (facts.status === 'draft') return facts.sentBack ? 'sent_back' : facts.waiting ? 'waiting' : 'draft';
  if ((facts.status === 'approved' || facts.status === 'scheduled') && (facts.daysPastDue ?? 0) > 0)
    return 'overdue';
  if (facts.status === 'approved' && BigInt(facts.paidCents ?? '0') > BigInt(0)) return 'part_paid';
  return facts.status;
}

export function BillStatusBadge(props: BillStatusFacts) {
  const look = LOOK[billShown(props)];
  return (
    <Badge tone={look.tone} icon={<look.Icon aria-hidden className="size-3" />}>
      {look.label}
    </Badge>
  );
}

/** The flags column: the receipt match and the agency hours check, when they found something. */
export function BillFlags({ receipt, agency }: { readonly receipt: boolean; readonly agency: boolean }) {
  if (!receipt && !agency) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {receipt ? (
        <Badge
          tone="warning"
          icon={<PackageSearch aria-hidden className="size-3" />}
          title="A line bills more than the warehouse received, or costs more than the purchase order"
        >
          Receipt
        </Badge>
      ) : null}
      {agency ? (
        <Badge
          tone="warning"
          icon={<Clock3 aria-hidden className="size-3" />}
          title="Billed hours differ from the hours Crew approved"
        >
          Hours
        </Badge>
      ) : null}
    </span>
  );
}

/** A stored decimal without trailing zeros: "304.000" reads "304". */
export function quantityWords(value: string): string {
  const [whole, fraction = ''] = value.split('.');
  const kept = fraction.replace(/0+$/, '');
  return `${Number(whole ?? '0').toLocaleString('en-US')}${kept ? `.${kept}` : ''}`;
}

/** A stored unit price as money: "3.7800" reads "$3.78", "0.0350" reads "$0.035". */
export function unitPriceWords(value: string): string {
  const [whole, fraction = ''] = value.split('.');
  const kept = fraction.replace(/0+$/, '').padEnd(2, '0');
  return `$${Number(whole ?? '0').toLocaleString('en-US')}.${kept}`;
}

/** "Due in 3 days", "12 days past due", "Due today". */
export function billDueWords(daysPastDue: number | null): string {
  if (daysPastDue === null) return '';
  if (daysPastDue > 0) return `${daysPastDue} ${daysPastDue === 1 ? 'day' : 'days'} past due`;
  if (daysPastDue === 0) return 'Due today';
  return `Due in ${-daysPastDue} ${daysPastDue === -1 ? 'day' : 'days'}`;
}
