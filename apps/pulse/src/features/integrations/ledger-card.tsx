'use client';
/**
 * The KitStak Ledger card on Settings, Connected apps (docs/ledger/SPEC.md 9.4). Sent Ledger
 * invoices come in as billed per job; approved bills and expenses with a Pulse cost category come in
 * as costs. Once Ledger has sent an invoice, billed comes from Ledger and no longer from WMS bills,
 * so a bill and its invoice never both count. Rows from Ledger are changed in Ledger.
 */
import { useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, CircleCheck, RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { AppIcon } from '@kitstak/ui/app-icon';
import { Button, toast } from '@/components/ui';
import { Panel } from '@/components/layout/page';
import { RelativeTime } from '@/components/pulse/local-time';
import { useServerAction } from '@/lib/hooks/use-action';
import { syncLedgerNowAction } from '@/server/actions/integrations';
import type { LedgerConnectionDTO } from '@/server/domain';

export function LedgerCard({
  initial,
  canManage,
}: {
  readonly initial: LedgerConnectionDTO;
  readonly canManage: boolean;
}) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const sync = useServerAction(syncLedgerNowAction, { errorTitle: "Couldn't sync with Ledger" });

  const runSync = async () => {
    const result = await sync.run({});
    if (!result) return;
    if (result.status === 'failed') toast.error("Couldn't finish the sync", result.message);
    else toast.success(result.message);
    setData((current) => ({
      ...current,
      lastSyncedAt: result.status === 'ok' ? new Date().toISOString() : current.lastSyncedAt,
      lastStatus: result.status,
      lastError: result.status === 'failed' ? result.message : null,
    }));
    router.refresh();
  };

  return (
    <Panel
      title="KitStak Ledger"
      action={
        canManage ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void runSync()}
            loading={sync.pending}
            leadingIcon={<RefreshCw aria-hidden />}
            data-testid="ledger-sync"
          >
            Sync now
          </Button>
        ) : null
      }
    >
      <div className="flex items-start gap-3" id="ledger" data-testid="ledger-card">
        <AppIcon app="ledger" size={32} />
        <div className="flex min-w-0 flex-col gap-1 text-sm">
          <p className="flex items-center gap-1.5 font-semibold text-fg">
            <CircleCheck aria-hidden className="size-4 text-success-text" /> Connected
          </p>
          <p className="text-fg-secondary">
            <ArrowDownToLine aria-hidden className="mr-1 inline size-3.5" />
            Invoices sent in Ledger count here as billed, job by job. Bills and expenses approved in Ledger
            count as costs when their account has a Pulse cost category. Change them in Ledger, and Pulse
            picks up the change.
          </p>
          <p className="text-fg-secondary">
            {data.billedSource === 'ledger'
              ? 'Billed comes from Ledger now. Warehouse bills from WMS no longer count as billed, so nothing counts twice.'
              : 'Billed still comes from WMS bills. It moves to Ledger by itself once Ledger sends its first invoice.'}
          </p>
          <p className="text-fg-muted">
            {data.lastSyncedAt ? (
              <>
                Last synced <RelativeTime iso={data.lastSyncedAt} />. {data.liveRevenue} billed{' '}
                {data.liveRevenue === 1 ? 'line' : 'lines'} and {data.liveCosts} cost{' '}
                {data.liveCosts === 1 ? 'line' : 'lines'} from Ledger count now.
              </>
            ) : (
              'Not synced yet. It runs by itself every few minutes while Pulse is in use.'
            )}
          </p>
          {data.lastError ? <p className="text-danger-text">{data.lastError}</p> : null}
          <a
            href={data.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-medium text-fg-link hover:underline"
          >
            Open Ledger <ArrowUpRight aria-hidden className="size-3.5" />
          </a>
        </div>
      </div>
    </Panel>
  );
}
