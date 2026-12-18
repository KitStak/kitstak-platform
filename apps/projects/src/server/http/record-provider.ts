import { INTEGRATION_TARGET_TYPES } from '@/lib/constants';

/** Core customers are shared. Ledger references have no live Projects reader. */
export function recordProvider(query: URLSearchParams) {
  const type = INTEGRATION_TARGET_TYPES.find((value) => value === query.get('type'));
  if (type?.startsWith('crm_')) return 'crm';
  if (type?.startsWith('wms_')) return 'wms';
}
