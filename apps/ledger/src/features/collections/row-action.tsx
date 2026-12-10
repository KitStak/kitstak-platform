'use client';

/** A small row button that asks first, runs a server action, then refreshes the page with a toast. */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button, ConfirmDialog, toast } from '@/components/ui';

export function RowAction({
  label,
  confirm,
  description,
  run,
  destructive = false,
  testId,
}: {
  readonly label: string;
  readonly confirm: string;
  readonly description: string;
  readonly run: () => Promise<{ ok: boolean; error?: { message: string } }>;
  readonly destructive?: boolean;
  readonly testId?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <>
      <Button
        size="xs"
        variant={destructive ? 'ghost' : 'secondary'}
        onClick={() => setOpen(true)}
        data-testid={testId}
      >
        {label}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={confirm}
        description={description}
        confirmLabel={label}
        destructive={destructive}
        loading={pending}
        onConfirm={() =>
          startTransition(async () => {
            const result = await run();
            setOpen(false);
            if (!result.ok) return void toast.error(result.error?.message ?? 'That did not work.');
            toast.success('Done');
            router.refresh();
          })
        }
      />
    </>
  );
}
