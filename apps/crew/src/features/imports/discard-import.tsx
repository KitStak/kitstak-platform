'use client';
/** Takes an import that was never brought in (still sending, stopped, or checked and left) off the list. */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { Button, ConfirmDialog } from '@/components/ui';
import { discardImportAction } from '@/server/actions/imports';
import { useRun } from '@/features/people/bits';

export function DiscardImport({
  batchId,
  fileName,
  afterHref,
}: {
  readonly batchId: string;
  readonly fileName: string;
  /** Where to go once it is gone (the file's own page no longer exists). */
  readonly afterHref?: string;
}) {
  const { run, pending } = useRun();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        leadingIcon={<Trash2 aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="import-discard"
      >
        Discard
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        destructive
        title="Discard this import?"
        description={`Crew takes ${fileName} off the list. It was never brought in, so no people, time or wages change.`}
        confirmLabel="Discard"
        loading={pending === 'discard'}
        onConfirm={async () => {
          if (
            await run('discard', () => discardImportAction({ batchId }), {
              success: 'Import discarded',
              refresh: !afterHref,
            })
          ) {
            setOpen(false);
            if (afterHref) router.push(afterHref);
          }
        }}
      />
    </>
  );
}
