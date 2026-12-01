#!/usr/bin/env node
/**
 * KitStak MCP server (stdio). Reads one organization's KitStak data: WMS, CRM, Projects and org
 * info, each only when the database role was granted it. With a platform API token it also offers
 * write tools that call the apps' own APIs as that person; the database role stays read only.
 * Logs go to stderr only: stdout carries the MCP protocol.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig, type Config } from './config.js';
import { CrmApi, CrmApiError } from './crm-api.js';
import {
  assertReadOnlyRole,
  canRead,
  canReadColumns,
  canReadUserNames,
  connect,
  resolveOrg,
  resolveTenant,
  type Org,
} from './db.js';
import { registerCrmTools } from './tools-crm.js';
import { registerCrmWriteTools } from './tools-crm-write.js';
import { ENTITLEMENT_COLUMNS, registerOrgTools } from './tools-org.js';
import { registerProjectsTools } from './tools-projects.js';
import { registerWmsTools } from './tools-wms.js';

export const VERSION = '0.3.0';

/**
 * The CRM API when the token may write there, else null with the reason on stderr. The read tools
 * work either way, except for a token of another organization: that is a setup mistake that could
 * write to the wrong place, so the server stops.
 */
async function crmWriter(config: Config, org: Org): Promise<CrmApi | null> {
  if (!config.apiToken) return null;
  const api = new CrmApi(config.crmUrl, config.apiToken);
  try {
    const info = await api.info();
    if (info.org.id !== org.id) {
      throw new Error(`KITSTAK_MCP_API_TOKEN belongs to ${info.org.name}, but this server reads ${org.name}. Use a token made in ${org.name}.`);
    }
    if (!info.scopes.includes('crm:write')) {
      console.error('kitstak-mcp: this API token cannot change CRM data, so there are no CRM write tools.');
      return null;
    }
    console.error(`kitstak-mcp: CRM write tools on, as ${info.user.name} (${info.role}), until ${info.expiresAt ?? 'unknown'}`);
    return api;
  } catch (error: unknown) {
    if (!(error instanceof CrmApiError)) throw error;
    console.error(`kitstak-mcp: no CRM write tools. ${error.message}`);
    return null;
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const sql = connect(config);
  const org = await resolveOrg(sql, config);
  const tenant = await resolveTenant(sql, org, config);
  const [crm, projects, canReadUsers, canReadEntitlements] = await Promise.all([
    Promise.all(
      ['crm.boards', 'crm.workspaces', 'crm.groups', 'crm.columns', 'crm.items'].map((t) => canRead(sql, t)),
    ).then((r) => r.every(Boolean)),
    Promise.all(['pm.projects', 'pm.tasks', 'pm.statuses'].map((t) => canRead(sql, t))).then((r) =>
      r.every(Boolean),
    ),
    canReadUserNames(sql),
    // Granted column by column (no Stripe ids), so check the columns org_overview reads.
    canReadColumns(sql, 'core.entitlements', ENTITLEMENT_COLUMNS),
  ]);
  const modules = [tenant && 'wms', crm && 'crm', projects && 'projects'].filter((m): m is string => !!m);
  if (modules.length === 0) {
    throw new Error(`This role cannot read any KitStak app for "${org.slug}". Run sql/readonly-role.sql.`);
  }
  const role = await assertReadOnlyRole(
    sql,
    [
      'core.organization',
      'core.entitlements',
      ...(tenant ? [`${tenant.schema}.shipment_orders`, `${tenant.schema}.inventory`] : []),
      'crm.items',
      'crm.boards',
      'pm.tasks',
      'pm.projects',
    ],
    config.allowWriteRole,
  );

  const crmApi = await crmWriter(config, org);

  const server = new McpServer(
    { name: 'kitstak', version: VERSION },
    {
      instructions:
        `${crmApi ? 'Read access, and CRM changes,' : 'Read-only access'} to KitStak for ${org.name}: ${modules.join(', ')}. ` +
        'WMS tools (wms_*) cover the warehouse: 3PL customers, orders, inventory, kits and work orders. ' +
        'CRM tools (crm_*) cover boards of leads, contacts, accounts and deals. ' +
        'Projects tools (projects_*) cover projects and tasks. ' +
        (crmApi
          ? 'CRM write tools are dry runs unless dry_run is false: show the person the dry run, and save only after they agree. Check one record before a batch. Nothing can be deleted.'
          : 'Nothing here can create or change data.'),
    },
  );
  const base = {
    sql,
    org,
    defaultLimit: config.defaultLimit,
    includePrivate: config.includePrivate,
    canReadUsers,
  };
  registerOrgTools(server, { ...base, tenant, modules, canReadEntitlements });
  if (tenant) registerWmsTools(server, { sql, tenant, defaultLimit: config.defaultLimit });
  if (crm) registerCrmTools(server, base);
  if (projects) registerProjectsTools(server, base);
  if (crmApi) registerCrmWriteTools(server, crmApi);

  const shutdown = async () => {
    await sql.end({ timeout: 5 }).catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await server.connect(new StdioServerTransport());
  console.error(
    `kitstak-mcp ${VERSION}: ${org.name} (${org.slug}), role ${role}, apps ${modules.join(',')}` +
      (tenant && tenant.clientIds !== 'all' ? `, WMS clients ${tenant.clientCodes.join(',')}` : '') +
      (crmApi ? ', CRM writes through the API' : ', read only'),
  );
}

main().catch((error: unknown) => {
  console.error(`kitstak-mcp failed to start: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
