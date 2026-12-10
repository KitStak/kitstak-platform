'use client';

/**
 * Resend invite, inside the Add user refusal for an address with an open invite to the
 * organization (F-46 follow-up to KS-09). Sends that invite again with a fresh expiry.
 */
import * as React from 'react';
import { Send } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';
import { normalizeEmail, PENDING_INVITE_MESSAGE } from '@/lib/grid-defs/admin/users';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';

/** True when the Email field shows the open invite refusal. PURE. */
export function showsResendInvite(message: string | undefined): boolean {
  return message === PENDING_INVITE_MESSAGE;
}

export function ResendInviteButton({ email }: { readonly email: string }) {
  const address = normalizeEmail(email);
  const [sending, setSending] = React.useState(false);
  // The address the invite went to; a different address starts over.
  const [sentTo, setSentTo] = React.useState<string | null>(null);
  const sent = sentTo === address;
  const resend = async () => {
    setSending(true);
    try {
      await apiRequest<{ email: string; expiresAt: string }>('/api/users/resend-invite', {
        method: 'POST',
        body: { email: address },
      });
      setSentTo(address);
      toast.success(
        'Invite sent again',
        `We emailed a new invite link to ${address}. It works for 7 days. Once they accept it, add them here.`,
      );
    } catch (error: unknown) {
      toast.error("Couldn't resend the invite", error instanceof Error ? error.message : undefined);
    } finally {
      setSending(false);
    }
  };
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      className="self-start"
      disabled={sending || sent}
      onClick={() => void resend()}
    >
      <Send aria-hidden className="h-3.5 w-3.5" />
      {sent ? 'Invite sent' : sending ? 'Sending…' : 'Resend invite'}
    </Button>
  );
}
