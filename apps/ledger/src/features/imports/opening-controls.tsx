'use client';
/** The two writes of the opening page (SPEC 7.2): set the opening date, and finish the opening. */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button, ConfirmDialog, Field, IsoDatePicker, toast } from '@/components/ui';
import { finishOpeningAction, setOpeningDateAction } from '@/server/actions/opening';

export function OpeningDateForm({
  value,
  locked,
}: {
  readonly value: string | null;
  readonly locked: boolean;
}) {
  const router = useRouter();
  const [date, setDate] = useState(value ?? '');
  const [pending, startTransition] = useTransition();
  const save = () =>
    startTransition(async () => {
      const result = await setOpeningDateAction({ date });
      if (!result.ok) {
        toast.error("Couldn't save the opening date", result.error.message);
        return;
      }
      toast.success('Opening date saved');
      router.refresh();
    });
  return (
    <div className="flex flex-wrap items-end gap-3" data-testid="opening-date-form">
      <Field
        label="Opening date"
        hint="Usually the last day of a month or year your old books are closed through."
        className="w-full sm:w-64"
      >
        {({ inputId }) => (
          <IsoDatePicker
            id={inputId}
            value={date}
            onChange={(next) => setDate(next ?? '')}
            disabled={locked}
          />
        )}
      </Field>
      {locked ? null : (
        <Button
          onClick={save}
          loading={pending}
          disabled={!date || date === value}
          data-testid="opening-date-save"
        >
          Save the date
        </Button>
      )}
    </div>
  );
}

export function FinishOpening({
  openingDate,
  ready,
}: {
  readonly openingDate: string;
  readonly ready: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const finish = () =>
    startTransition(async () => {
      const result = await finishOpeningAction();
      if (!result.ok) {
        toast.error("Couldn't finish the opening", result.error.message);
        setOpen(false);
        return;
      }
      toast.success('Opening finished', 'Everything on or before the opening date is closed for good.');
      setOpen(false);
      router.refresh();
    });
  return (
    <>
      <Button onClick={() => setOpen(true)} disabled={!ready} data-testid="opening-finish">
        Finish the opening
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Finish the opening?"
        description={`Your opening month and every month before it close for good. Nothing dated on or before ${openingDate} can change after this, and it never reopens. Check the balance sheet against your old books first.`}
        confirmLabel="Finish and close for good"
        loading={pending}
        onConfirm={finish}
      />
    </>
  );
}
