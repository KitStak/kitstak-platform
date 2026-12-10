'use client';
/**
 * Quick add: client, job name, units, price per unit, Enter. The job starts at once with the
 * General job type and a quote made from the price. "More options" opens the full wizard.
 */
import { useRef, useState } from 'react';
import { CornerDownLeft, Plus } from 'lucide-react';
import { Button, Input, toast } from '@/components/ui';
import { ButtonLink } from '@/components/pulse/button-link';
import { clientBoxProblem, matchClientName } from '@/lib/client-names';
import { formatMoney } from '@/lib/format';
import { mulQuantityPrice } from '@/lib/money';
import { routes } from '@/lib/routes';
import type { ClientDTO, JobDetailDTO } from '@/lib/types';
import { deleteClientAction } from '@/server/actions/catalog';
import { deleteJobAction, quickAddJobAction } from '@/server/actions/jobs';
import { ClientCombo, NO_CLIENT, type ClientChoice } from './client-combo';

const NUMBER = /^\d+(\.\d{1,3})?$/;
const PRICE = /^\d+(\.\d{1,4})?$/;

function clean(value: string): string {
  return value.trim().replace(/[$,\s]/g, '');
}

export function QuickAddJob({
  clients,
  onAdded,
}: {
  readonly clients: readonly ClientDTO[];
  readonly onAdded: (job: JobDetailDTO) => void;
}) {
  const clientRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [client, setClient] = useState<ClientChoice>(NO_CLIENT);
  const [clientOpen, setClientOpen] = useState(false);
  const [name, setName] = useState('');
  const [units, setUnits] = useState('');
  const [price, setPrice] = useState('');
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [saving, setSaving] = useState(false);

  const unitsText = clean(units);
  const priceText = clean(price);
  const preview =
    NUMBER.test(unitsText) && PRICE.test(priceText) ? mulQuantityPrice(unitsText, priceText) : null;

  const submit = async () => {
    const next: Record<string, string> = {};
    // The client must be one from the list, or a new one the person chose to create. Loose text
    // that is the exact name of a client counts as that client; anything else has to be picked.
    const typedClient = client.text.trim();
    const found = matchClientName(typedClient, clients);
    const clientId = client.clientId ?? found.exact?.id ?? null;
    const makeClient = clientId === null && client.createNew;
    const clientProblem = clientBoxProblem(client, clients);
    if (clientProblem) next.client = clientProblem;
    if (!name.trim()) next.name = 'Give the job a name.';
    if (unitsText && !NUMBER.test(unitsText)) next.units = 'Type a number, like 5000.';
    if (priceText && !PRICE.test(priceText)) next.price = 'Type a price, like 1.25.';
    setErrors(next);
    if (Object.keys(next).length > 0) {
      if (next.client) {
        clientRef.current?.focus();
        setClientOpen(true);
      }
      return;
    }
    setSaving(true);
    const result = await quickAddJobAction({
      clientId,
      clientName: clientId ? null : typedClient,
      createClient: makeClient,
      name: name.trim(),
      plannedUnits: unitsText || null,
      unitPrice: priceText || null,
    });
    setSaving(false);
    if (!result.ok) {
      setErrors(result.error.fields ?? {});
      if (result.error.fields?.clientId ?? result.error.fields?.clientName) clientRef.current?.focus();
      else toast.error("Couldn't add the job", result.error.message);
      return;
    }
    const job = result.data;
    // The new client is a client like any other from here on, so the next job can reuse it.
    setClient({ text: job.clientName, clientId: job.clientId, createNew: false });
    setName('');
    setUnits('');
    setPrice('');
    onAdded(job);
    nameRef.current?.focus();
    toast.undo(`Added ${job.number}: ${job.name}`, {
      id: `job-add:${job.id}`,
      description: makeClient
        ? `Also made the new client ${job.clientName}. The job is active from today.`
        : 'It is active from today. Open it to add a plan and see the margin.',
      onUndo: async () => {
        const gone = await deleteJobAction({ jobId: job.id });
        if (!gone.ok) {
          toast.error("Couldn't undo", gone.error.message);
          return;
        }
        // Undo takes back the client this add made too, so no empty client is left behind.
        if (makeClient) {
          const clientGone = await deleteClientAction({ clientId: job.clientId });
          if (clientGone.ok) setClient(NO_CLIENT);
        }
        onAdded(job);
      },
    });
  };

  const clientError = errors.client ?? errors.clientId ?? errors.clientName ?? null;
  // The client box shows its own message, right under the box.
  const firstError =
    errors.name ?? errors.units ?? errors.plannedUnits ?? errors.price ?? errors.unitPrice ?? null;

  return (
    <form
      data-testid="quick-add"
      aria-label="Quick add a job"
      className="rounded-xl border border-dashed border-border-default bg-panel p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      noValidate
    >
      <div className="grid grid-cols-2 gap-2 md:grid-cols-[minmax(100px,1.1fr)_minmax(110px,1.6fr)_84px_104px_auto_auto] lg:grid-cols-[minmax(140px,1.1fr)_minmax(160px,1.6fr)_110px_120px_auto_auto] md:items-start">
        <div className="col-span-2 md:col-span-1">
          <ClientCombo
            clients={clients}
            value={client}
            onChange={(next) => {
              setClient(next);
              if (errors.client ?? errors.clientId ?? errors.clientName)
                setErrors((current) =>
                  Object.fromEntries(
                    Object.entries(current).filter(
                      ([key]) => !['client', 'clientId', 'clientName'].includes(key),
                    ),
                  ),
                );
            }}
            onPicked={() => nameRef.current?.focus()}
            open={clientOpen}
            onOpenChange={setClientOpen}
            error={clientError}
            inputRef={clientRef}
            testId="quick-client"
          />
        </div>
        <div className="col-span-2 md:col-span-1">
          <Input
            ref={nameRef}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Job name, like Holiday gift kits"
            aria-label="Job name"
            invalid={Boolean(errors.name)}
            maxLength={200}
            data-testid="quick-name"
          />
        </div>
        <Input
          value={units}
          onChange={(event) => setUnits(event.target.value)}
          placeholder="Units"
          aria-label="Units to make"
          inputMode="decimal"
          invalid={Boolean(errors.units ?? errors.plannedUnits)}
          data-testid="quick-units"
        />
        <Input
          value={price}
          onChange={(event) => setPrice(event.target.value)}
          placeholder="Price each"
          aria-label="Price per unit"
          inputMode="decimal"
          leadingIcon={<span className="text-fg-muted">$</span>}
          invalid={Boolean(errors.price ?? errors.unitPrice)}
          data-testid="quick-price"
        />
        <Button
          type="submit"
          // The page header keeps the one crimson button (New job).
          variant="secondary"
          loading={saving}
          leadingIcon={<Plus aria-hidden />}
          trailingIcon={<CornerDownLeft aria-hidden className="hidden opacity-60 lg:block" />}
          data-testid="quick-submit"
        >
          Create job
        </Button>
        <ButtonLink href={routes.newJob({ name: name.trim() || undefined })} variant="ghost">
          More options
        </ButtonLink>
      </div>
      <p className="mt-2 text-xs text-fg-muted" aria-live="polite">
        {firstError ? (
          <span role="alert" className="font-medium text-danger-text">
            {firstError}
          </span>
        ) : preview !== null ? (
          <>
            That is <span className="font-medium text-fg tabular-nums">{formatMoney(preview)}</span> of
            revenue. Open the job after to add a plan and see the margin.
          </>
        ) : (
          'The job starts today.'
        )}
      </p>
    </form>
  );
}
