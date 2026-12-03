'use client';
/** Takes an import that was never brought in (still sending, or checked and left) off the list. */
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button, ConfirmDialog } from '@/components/ui';
import { discardImportAction } from '@/server/actions/imports';
import { useRun } from '@/features/people/bits';

export function DiscardImport({
  batchId,
  fileName,
}: {
  readonly batchId: string;
  readonly fileName: string;
}) {
  const { run, pending } = useRun();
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
          if (await run('discard', () => discardImportAction({ batchId }), { success: 'Import discarded' }))
            setOpen(false);
        }}
      />
    </>
  );
}
