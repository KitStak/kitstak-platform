import { isWmsSchemaName } from './wms-tenants';

/** CRM and WMS have their read contracts in db. Use the host's cached, parameterized
 * table lookup. Call only after checking the plan and resolving the org's active schema. */
type Lookup = (qualified: string) => Promise<boolean>;

export async function crmReady(exists: Lookup): Promise<boolean> {
  return (await exists('crm.items')) && (await exists('crm.boards')) && (await exists('crm.columns'));
}

export async function wmsReady(schema: string, exists: Lookup): Promise<boolean> {
  return (
    isWmsSchemaName(schema) &&
    (await exists(`"${schema}"."warehouses"`)) &&
    (await exists(`"${schema}"."shipment_orders"`))
  );
}
