'use client';
/** Not ours (SPEC 4.9): a bank error or money that is not this business's, with a note. */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Textarea,
  toast,
} from '@/components/ui';
import { markNotOursAction } from '@/server/actions/bank';
import type { BankLineDto } from '@/server/domain/bank-reads';
import { formatIsoDate } from '@/lib/dates';
import { directionWords, lineAmount } from './words';

export function NotOursDialog({
  line,
  onClose,
}: {
  readonly line: BankLineDto;
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const [note, setNote] = useState('');
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const result = await markNotOursAction({ lineId: line.id, note });
      if (!result.ok) return void toast.error(result.error.message);
      toast.success('Marked not ours');
      onClose();
      router.refresh();
    });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm">
        <DialogHeader
          title="Not ours?"
          description={`${formatIsoDate(line.postedOn)}, ${line.description}. ${directionWords(line.amountCents)} ${lineAmount(line.amountCents)}. Use this for a bank error. Nothing is posted.`}
        />
        <DialogBody>
          <Field label="What happened" required hint="Your note stays with the line for your accountant.">
            {({ inputId, describedBy }) => (
              <Textarea
                id={inputId}
                aria-describedby={describedBy}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={3}
                maxLength={500}
                placeholder="Bank error, reversed on the 14th"
                autoFocus
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={save}
            loading={pending}
            disabled={!note.trim()}
            data-testid="bank-not-ours-confirm"
          >
            Mark not ours
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
