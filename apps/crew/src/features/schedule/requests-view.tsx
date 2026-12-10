'use client';
import { useState } from 'react';
import { AlertTriangle, Check, Inbox, X } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import { Badge, Button, Input } from '@/components/ui';
import { decideRequestAction } from '@/server/actions/schedule';
import type { RequestDto } from '@/server/domain/shift-requests';
import { REQUEST_LABELS } from '@/lib/schedule';
import { formatWhen } from '@/lib/dates';
import { useRun } from '@/features/people/bits';
import { describeRequest, requestStatusLabel } from './describe-request';

function PendingRow({ request }: { readonly request: RequestDto }) {
  const { run, pending, fields } = useRun();
  const [note, setNote] = useState('');
  const needsCoworker = request.kind === 'swap' && request.peerAnswer !== 'agreed';
  const decide = (approve: boolean) =>
    run(
      approve ? 'yes' : 'no',
      () => decideRequestAction({ requestId: request.id, approve, note: note.trim() || null }),
      { success: approve ? 'Approved' : 'Declined' },
    );
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border-subtle p-3" data-testid="request-row">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="info">{REQUEST_LABELS[request.kind]}</Badge>
        <span className="text-sm text-fg">{describeRequest(request)}</span>
        <span className="text-xs text-fg-muted">{request.siteName}</span>
        {request.kind === 'swap' ? (
          <Badge tone={needsCoworker ? 'warning' : 'success'}>{requestStatusLabel(request)}</Badge>
        ) : null}
      </div>
      {request.note ? <p className="text-sm text-fg-secondary">Their note: {request.note}</p> : null}
      {needsCoworker ? (
        <p className="text-sm text-fg-secondary">
          You can approve this after {request.toName ?? 'the coworker'} says yes in My work.
        </p>
      ) : null}
      {request.unsent ? (
        <p className="text-sm text-warning-text">
          This shift has changes that were not sent. Send changes on the schedule, then decide.
        </p>
      ) : null}
      {request.full ? (
        <p className="text-sm text-warning-text">
          This shift is full now. Add a slot on the schedule before you approve.
        </p>
      ) : null}
      {request.warnings.length > 0 ? (
        <ul className="flex flex-col gap-1" data-testid="request-warnings">
          {request.warnings.map((warning, index) => (
            <li key={index} className="flex items-center gap-1 text-sm text-warning-text">
              <AlertTriangle aria-hidden className="size-3.5" />
              {warning.text}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Note to the person"
          placeholder={request.needsReason ? 'Reason, needed to approve' : 'Note to the person (optional)'}
          value={note}
          invalid={Boolean(fields.overrideReason)}
          onChange={(event) => setNote(event.target.value)}
          containerClassName="w-80"
        />
        <Button
          size="sm"
          leadingIcon={<Check aria-hidden />}
          loading={pending === 'yes'}
          disabled={
            needsCoworker || request.unsent || request.full || (request.needsReason && note.trim().length < 3)
          }
          onClick={() => void decide(true)}
          data-testid="request-approve"
        >
          Approve
        </Button>
        <Button
          size="sm"
          variant="secondary"
          leadingIcon={<X aria-hidden />}
          loading={pending === 'no'}
          onClick={() => void decide(false)}
          data-testid="request-decline"
        >
          Decline
        </Button>
      </div>
    </li>
  );
}

export function RequestsView({
  pending,
  recent,
}: {
  readonly pending: readonly RequestDto[];
  readonly recent: readonly RequestDto[];
}) {
  return (
    <div className="flex flex-col gap-4">
      <Panel title={`Waiting (${pending.length})`}>
        {pending.length === 0 ? (
          <Teach
            testId="requests-empty"
            icon={Inbox}
            title="Nothing waiting"
            why="When someone asks to pick up an open shift, swap or drop one, it shows here."
            size="sm"
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {pending.map((request) => (
              <PendingRow key={request.id} request={request} />
            ))}
          </ul>
        )}
      </Panel>
      {recent.length > 0 ? (
        <Panel title="Decided in the last 14 days">
          <ul className="divide-y divide-border-subtle">
            {recent.map((request) => (
              <li key={request.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <Badge tone={request.status === 'approved' ? 'success' : 'neutral'}>
                  {requestStatusLabel(request)}
                </Badge>
                <span className="text-fg">{describeRequest(request)}</span>
                {request.decisionNote ? (
                  <span className="text-fg-secondary">Note: {request.decisionNote}</span>
                ) : null}
                <span className="ml-auto text-xs text-fg-muted">
                  {formatWhen(request.decidedAt ?? request.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}
