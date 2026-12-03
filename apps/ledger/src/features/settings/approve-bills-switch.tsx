'use client';
/** The bookkeeper switch on People and roles (SPEC 3.3): this bookkeeper approves bills too. */
import { useState, useSyncExternalStore, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Switch, toast } from '@/components/ui';
import { setCanApproveBillsAction } from '@/server/actions/bills';

export function ApproveBillsSwitch({
  userId,
  name,
  on,
  canManage,
}: {
  readonly userId: string;
  readonly name: string;
  readonly on: boolean;
  readonly canManage: boolean;
}) {
  const router = useRouter();
  const [checked, setChecked] = useState(on);
  const [pending, start] = useTransition();
  // Radix draws a hidden form input beside the switch whose inline style can differ between the server and the
  // browser (a hydration warning on /welcome). The switch is drawn in the browser only; the server sends a same
  // size stand in with the same words, so nothing moves.
  const mounted = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
  if (!mounted) {
    return (
      <div className="flex items-start justify-between gap-4" aria-hidden>
        <span className="text-base text-fg">Approves bills</span>
        <span className="flex h-5 items-center pointer-coarse:h-7">
          <span
            className={`inline-flex h-4 w-7 rounded-full pointer-coarse:h-7 pointer-coarse:w-12 ${checked ? 'bg-primary' : 'bg-border-strong'}`}
          />
        </span>
      </div>
    );
  }
  return (
    <Switch
      size="sm"
      checked={checked}
      disabled={!canManage || pending}
      onCheckedChange={(value) => {
        const next = value === true;
        setChecked(next);
        start(async () => {
          const result = await setCanApproveBillsAction({ userId, on: next });
          if (!result.ok) {
            setChecked(!next);
            toast.error(result.error.message);
            return;
          }
          toast.success(next ? `${name} can approve bills` : `${name} no longer approves bills`);
          router.refresh();
        });
      }}
      label="Approves bills"
    />
  );
}

function noSubscribe(): () => void {
  return () => undefined;
}
