import 'server-only';
/**
 * The QuickBooks chip on a document page (docs/ledger/SPEC.md 6 "Sync status chip when QuickBooks is
 * connected"). Shows nothing when no accounting tool is connected. Links to where a person acts on it.
 */
import Link from 'next/link';
import { Badge } from '@/components/ui';
import type { DomainContext } from '@/server/domain/_shared';
import { syncChipFor } from '@/server/domain/sync-reads';

const TONE = {
  synced: 'success',
  waiting: 'info',
  failed: 'danger',
  conflict: 'warning',
  stopped: 'neutral',
  skipped: 'neutral',
} as const;
const ANCHOR = {
  synced: '',
  waiting: '',
  failed: '#problems',
  conflict: '#conflicts',
  stopped: '',
  skipped: '',
} as const;

export async function SyncChip({
  ctx,
  localType,
  localId,
}: {
  readonly ctx: DomainContext;
  readonly localType: string;
  readonly localId: string;
}) {
  const chip = await syncChipFor(ctx, localType, localId);
  if (!chip) return null;
  return (
    <Link
      href={`/settings/accounting${ANCHOR[chip.status]}`}
      className="rounded-full focus-visible:outline-2 focus-visible:outline-focus"
      data-testid="sync-chip"
      title="Open Accounting tool"
    >
      <Badge tone={TONE[chip.status]}>{chip.words}</Badge>
    </Link>
  );
}
