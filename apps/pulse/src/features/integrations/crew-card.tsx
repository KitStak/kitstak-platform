'use client';
/**
 * The KitStak Crew card on Settings, Connected apps (docs/crew/SPEC.md 8.2). Approved Crew weeks come
 * in as paid hours with no file; a week reopened in Crew goes back out. "Put Crew job hours on Log
 * work" (off by default, owners and admins) also writes approved job hours as Log work lines. "Bring
 * labor classes and wages from Crew" shows a preview first and saves only on the second press.
 */
import { useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, CircleCheck, CircleDashed, RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { AppIcon } from '@kitstak/ui/app-icon';
import { Button, Switch, toast } from '@/components/ui';
import { Panel } from '@/components/layout/page';
import { formatMoney } from '@/lib/format';
import { RelativeTime } from '@/components/pulse/local-time';
import { useServerAction } from '@/lib/hooks/use-action';
import {
  bringCrewWagesAction,
  previewCrewWagesAction,
  syncCrewNowAction,
} from '@/server/actions/integrations';
import { updateSettingsAction } from '@/server/actions/settings';
import type { CrewConnectionDTO, CrewWagesPreviewDTO } from '@/server/domain';

const AUTO_JOB_HOURS_LABEL = 'Put Crew job hours on Log work';

const OUTCOME_WORDS: Readonly<Record<CrewWagesPreviewDTO['rows'][number]['outcome'], string>> = {
  add: 'Adds a rate dated today',
  no_wage: 'No wage in Crew, nothing to bring',
  has_rate_today: 'Already has a rate dated today',
  already_sent: 'Already brought over',
};

export function CrewCard({
  initial,
  canManage,
  canManageRates,
  canChangeSettings,
}: {
  readonly initial: CrewConnectionDTO;
  readonly canManage: boolean;
  readonly canManageRates: boolean;
  /** Owners and admins: the same right as every other workspace setting. */
  readonly canChangeSettings: boolean;
}) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const [preview, setPreview] = useState<CrewWagesPreviewDTO | null>(null);
  const sync = useServerAction(syncCrewNowAction, { errorTitle: "Couldn't sync with Crew" });
  const look = useServerAction(previewCrewWagesAction, { errorTitle: "Couldn't read Crew" });
  const bring = useServerAction(bringCrewWagesAction, { errorTitle: "Couldn't bring the wages" });
  const [savingAuto, setSavingAuto] = useState(false);

  const setAutoJobHours = async (value: boolean) => {
    setSavingAuto(true);
    // Show the new position at once. Put it back if the save fails.
    setData((current) => ({ ...current, autoJobHours: value }));
    try {
      const result = await updateSettingsAction({ crewAutoJobHours: value });
      if (!result.ok) {
        setData((current) => ({ ...current, autoJobHours: !value }));
        toast.error("Couldn't save your change", result.error.message);
        return;
      }
      toast.success(`${AUTO_JOB_HOURS_LABEL}: ${value ? 'on' : 'off'}`);
      router.refresh();
    } finally {
      setSavingAuto(false);
    }
  };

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

  const runPreview = async () => {
    const result = await look.run({});
    if (result) setPreview(result);
  };

  const runBring = async () => {
    const result = await bring.run({});
    if (!result) return;
    toast.success(result.message);
    setPreview(null);
    router.refresh();
  };

  return (
    <Panel
      title="KitStak Crew"
      action={
        canManage ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void runSync()}
            loading={sync.pending}
            leadingIcon={<RefreshCw aria-hidden />}
            data-testid="crew-sync"
          >
            Sync now
          </Button>
        ) : null
      }
    >
      <div className="flex flex-col gap-4" id="crew" data-testid="crew-card">
        <div className="flex items-start gap-3">
          <AppIcon app="crew" size={32} />
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <p className="flex items-center gap-1.5 font-semibold text-fg">
              <CircleCheck aria-hidden className="size-4 text-success-text" /> Connected
            </p>
            <p className="text-fg-secondary">
              <ArrowDownToLine aria-hidden className="mr-1 inline size-3.5" />
              Each week a supervisor approves in Crew comes in here as paid hours, per site, day and labor
              class. No file needed. If the week is reopened in Crew, its hours go back out until it is
              approved again.
            </p>
            <p className="text-fg-muted">
              {data.lastSyncedAt ? (
                <>
                  Last synced <RelativeTime iso={data.lastSyncedAt} />. {data.livePunches}{' '}
                  {data.livePunches === 1 ? 'day of hours' : 'days of hours'} from Crew count now.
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
              Open Crew <ArrowUpRight aria-hidden className="size-3.5" />
            </a>
          </div>
        </div>

        <div
          className="flex items-start gap-3 border-t border-border-subtle pt-4"
          data-testid="crew-auto-job-hours"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
            <p className="font-semibold text-fg">{AUTO_JOB_HOURS_LABEL}</p>
            <p className="max-w-[64ch] text-fg-secondary">
              Off: hours people clock onto a job in Crew show on Log work as a suggestion, and a supervisor
              saves them. On: each approved Crew week also puts those hours on the job&apos;s Log work lines
              by itself, shared out by the time each person spent on each job. Overtime is shared the same
              way, and time not on a job stays paid time not on any job.
            </p>
            <p className="max-w-[64ch] text-fg-muted">
              A line someone saved by hand is never changed or added to. Turning it off stops new lines and
              keeps the ones already there. Weeks approved before you turn it on are not filled in.
              {data.autoJobHours || data.liveJobLines > 0
                ? ` ${data.liveJobLines} ${data.liveJobLines === 1 ? 'Log work line comes' : 'Log work lines come'} from Crew now.`
                : null}
            </p>
          </div>
          <Switch
            size="sm"
            checked={data.autoJobHours}
            disabled={!canChangeSettings || savingAuto}
            onCheckedChange={(value) => void setAutoJobHours(value)}
            aria-label={AUTO_JOB_HOURS_LABEL}
            data-testid="switch-crewAutoJobHours"
          />
        </div>

        {canManageRates ? (
          <div className="flex flex-col gap-3 border-t border-border-subtle pt-4" data-testid="crew-wages">
            <div className="flex flex-col gap-1 text-sm">
              <p className="font-semibold text-fg">Bring labor classes and wages from Crew</p>
              <p className="max-w-[64ch] text-fg-secondary">
                Pulse keeps the rates. This makes any labor class Pulse is missing and one rate per class
                dated today, using the average wage of the people in that class over the last 8 weeks and your
                default burdens. You see it first and nothing is saved until you press Bring them over.
              </p>
            </div>
            {preview === null ? (
              <div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void runPreview()}
                  loading={look.pending}
                  data-testid="crew-wages-preview"
                >
                  Show me what comes over
                </Button>
              </div>
            ) : preview.state !== 'ready' ? (
              <p className="text-sm text-warning-text" role="status">
                {preview.state === 'no_access'
                  ? 'Your Crew role cannot see pay, so the wages cannot be read. A Crew owner or payroll person can do this.'
                  : 'Crew could not be read just now. Try again in a minute.'}
              </p>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[520px] text-sm">
                    <thead>
                      <tr className="text-left text-xs text-fg-muted">
                        <th className="py-1 pr-3 font-medium">Crew class</th>
                        <th className="py-1 pr-3 font-medium">In Pulse</th>
                        <th className="py-1 pr-3 text-right font-medium">Wage an hour</th>
                        <th className="py-1 pr-3 text-right font-medium">People</th>
                        <th className="py-1 font-medium">What happens</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-subtle">
                      {preview.rows.map((row) => (
                        <tr key={row.crewClassId}>
                          <td className="py-1.5 pr-3 text-fg">{row.name}</td>
                          <td className="py-1.5 pr-3 text-fg-secondary">
                            {row.pulseClassName ?? 'New class'}
                          </td>
                          <td className="py-1.5 pr-3 text-right tabular-nums">
                            {row.wageCents === null ? 'None' : formatMoney(row.wageCents)}
                          </td>
                          <td className="py-1.5 pr-3 text-right tabular-nums">{row.people}</td>
                          <td className="py-1.5 text-fg-secondary">
                            {row.outcome === 'add' ? null : (
                              <CircleDashed aria-hidden className="mr-1 inline size-3.5" />
                            )}
                            {OUTCOME_WORDS[row.outcome]}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    onClick={() => void runBring()}
                    loading={bring.pending}
                    disabled={preview.toAdd === 0}
                    data-testid="crew-wages-bring"
                  >
                    {preview.toAdd === 0
                      ? 'Nothing new to bring'
                      : `Bring ${preview.toAdd} ${preview.toAdd === 1 ? 'rate' : 'rates'} over`}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </Panel>
  );
}
