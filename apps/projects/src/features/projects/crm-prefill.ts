/**
 * Picking a CRM deal or account on a new project fills in what the CRM already knows (fix list
 * F-29): the project name, when nobody has typed one, and the client the account is linked to,
 * when none is picked yet. Nothing the person chose is ever replaced.
 */
import type { ResolvedTargetDTO } from '@/lib/hooks/use-data';

export interface CrmPrefillData {
  readonly name: string;
  readonly customer: { readonly id: string; readonly title: string } | null;
}

export interface CrmPrefillPatch {
  readonly name?: string;
  readonly customer?: ResolvedTargetDTO;
}

export function crmPrefillPatch(
  state: { readonly nameInput: string | null; readonly customer: ResolvedTargetDTO | null },
  prefill: CrmPrefillData | null,
): CrmPrefillPatch {
  if (!prefill) return {};
  const name = prefill.name.trim();
  return {
    ...(state.nameInput === null && name ? { name } : {}),
    ...(state.customer === null && prefill.customer
      ? {
          customer: {
            type: 'core_customer',
            id: prefill.customer.id,
            title: prefill.customer.title,
            status: null,
            url: null,
          },
        }
      : {}),
  };
}
