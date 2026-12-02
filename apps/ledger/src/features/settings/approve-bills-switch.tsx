'use client';
/** The bookkeeper switch on People and roles (SPEC 3.3): this bookkeeper approves bills too. */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Switch, toast } from '@/components/ui';
import { setCanApproveBillsAction } from '@/server/actions/bills';

export function ApproveBillsSwitch({ userId, name, on, canManage }: { readonly userId: string; readonly name: string; readonly on: boolean; readonly canManage: boolean }) {
  const router = useRouter();
  const [checked, setChecked] = useState(on);
  const [pending, start] = useTransition();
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
