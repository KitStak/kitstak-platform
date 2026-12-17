import * as React from 'react';

interface PendingInvitation {
  readonly id: string;
  readonly orgName: string;
  readonly inviterName: string | null;
}

/** Only the Portal invitation page may confirm the recipient and accept the invitation. */
export function JoinInvitations({
  invitations,
  portal,
}: {
  readonly invitations: readonly PendingInvitation[];
  readonly portal: string;
}) {
  if (portal === 'https://preview-unavailable.invalid') {
    return <p className="mt-6 text-base text-fg-secondary">Portal is unavailable for this preview.</p>;
  }
  return (
    <ul className="mt-6 flex flex-col gap-3 text-left" data-testid="join-invitations">
      {invitations.map((invitation) => (
        <li
          key={invitation.id}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-subtle bg-sunken px-4 py-3"
        >
          <div className="min-w-0">
            <p className="truncate text-base font-semibold text-fg">{invitation.orgName}</p>
            <p className="text-sm text-fg-secondary">
              {invitation.inviterName ? `${invitation.inviterName} invited you.` : 'You were invited.'}
            </p>
          </div>
          <a
            href={new URL(`/invite/${encodeURIComponent(invitation.id)}`, portal).href}
            className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-base font-medium text-primary-fg hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            data-testid={`join-${invitation.id}`}
          >
            Join in Portal
          </a>
        </li>
      ))}
    </ul>
  );
}
