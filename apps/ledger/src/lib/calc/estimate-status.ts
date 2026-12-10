/**
 * The status an estimate shows (docs/ledger/SPEC.md 4.5, estimates): Draft, Sent, Accepted,
 * Declined, Expired, or Turned into an invoice. "Expired" is never stored: a sent estimate whose
 * good until date has passed shows as expired, and accepting it is closed. Pure.
 */
export const ESTIMATE_STATUSES = ['draft', 'sent', 'accepted', 'declined', 'invoiced'] as const;
export type EstimateStatus = (typeof ESTIMATE_STATUSES)[number];
export type EstimateShownStatus = EstimateStatus | 'expired';

export function estimateShownStatus(
  status: EstimateStatus,
  expiresOn: string | null,
  today: string,
): EstimateShownStatus {
  return status === 'sent' && expiresOn !== null && expiresOn < today ? 'expired' : status;
}

export const ESTIMATE_STATUS_WORDS: Readonly<Record<EstimateShownStatus, string>> = {
  draft: 'Draft',
  sent: 'Sent',
  accepted: 'Accepted',
  declined: 'Declined',
  expired: 'Expired',
  invoiced: 'Turned into an invoice',
};

/** Can the customer still say yes or no on the view page? */
export function customerCanDecide(status: EstimateStatus, expiresOn: string | null, today: string): boolean {
  return estimateShownStatus(status, expiresOn, today) === 'sent';
}
