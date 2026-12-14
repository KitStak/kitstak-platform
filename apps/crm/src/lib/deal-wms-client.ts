/**
 * The WMS client line under a won deal (fix list F-29): once a deal is won, the client should be
 * set up in the warehouse once, from the CRM account, not typed again. Pure, shared by the server
 * (which link to offer) and the chip (what it says).
 */

export interface DealWmsClientDto {
  readonly canOrder?: boolean;
  /** False: not a won deal, no WMS for this org, or nothing to say. The chip is hidden. */
  readonly show: boolean;
  /** The WMS client the deal's account is linked to, or null. */
  readonly client: { readonly code: string; readonly name: string; readonly url: string } | null;
  /** The deal's account, when it has one the caller can read. */
  readonly accountName: string | null;
  /** Opens a new WMS client filled in from the account, linked to it on save. Null when linked or with no account. */
  readonly newClientUrl: string | null;
}

export const HIDDEN_DEAL_WMS_CLIENT: DealWmsClientDto = {
  show: false,
  client: null,
  accountName: null,
  newClientUrl: null,
};

/** A new WMS client started from a CRM account (the WMS clients page reads `new` and `crmAccount`). */
export function newWmsClientUrl(wmsBase: string, accountItemId: string): string {
  return `${wmsBase.replace(/\/+$/, '')}/clients?new=1&crmAccount=${encodeURIComponent(accountItemId)}`;
}

/** The chip's words: [label] for a linked client, else [label, action]. */
export function dealWmsClientParts(dto: DealWmsClientDto): readonly string[] {
  if (dto.client) return [`WMS client ${dto.client.code}`];
  return ['Won, no WMS client yet', 'Add client'];
}
