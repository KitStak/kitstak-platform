/**
 * The WMS permission catalog lives in `@kitstak/db/wms-permission-catalog`, beside the access rule
 * (`@kitstak/db/wms-access`) that the WMS and the Portal both read. Re-exported here so WMS code
 * keeps its import path.
 *
 * PURE module (no server imports): safe for client components.
 */
export * from '@kitstak/db/wms-permission-catalog';
