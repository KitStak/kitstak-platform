#!/usr/bin/env node
/**
 * KitStak MCP server (stdio). Reads one organization's KitStak data: WMS, CRM, Projects and org
 * info, when the database grants and current plan allow it. With a platform API token it also offers
 * write tools that call the apps' own APIs as that person; the database role stays read only.
 * Logs go to stderr only: stdout carries the MCP protocol.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig, type Config } from './config.js';
import { AppApiError, type TokenInfo } from './app-api.js';
import { CrmApi } from './crm-api.js';
import {
  assertReadOnlyRole,
  canRead,
  canReadColumns,
  canReadUserNames,
  connect,
  readableApps,
  readShared,
  resolveOrg,
  resolveTenant,
  type Org,
} from './db.js';
import { registerCrmTools } from './tools-crm.js';
import { registerCrmWriteTools } from './tools-crm-write.js';
import { CrewApi } from './crew-api.js';
import { LedgerApi } from './ledger-api.js';
import { ProjectsApi } from './projects-api.js';
import { PulseApi } from './pulse-api.js';
import { registerCrewImportTools } from './tools-crew-import.js';
import { registerCrewReadTools } from './tools-crew-read.js';
import {
  registerCrewPeopleTools,
  registerCrewScheduleTools,
  registerCrewSetupTools,
} from './tools-crew-write.js';
import { registerLedgerImportTools } from './tools-ledger-import.js';
import { registerLedgerReadTools } from './tools-ledger-read.js';
import { registerLedgerPartyTools, registerLedgerSetupTools } from './tools-ledger-write.js';
import { registerPulseEntryTools } from './tools-pulse-entries.js';
import { registerPulseImportTools } from './tools-pulse-import.js';
import { registerPulseJobTools } from './tools-pulse-jobs.js';
import { registerPulseReadTools } from './tools-pulse-read.js';
import { registerPulseSetupTools } from './tools-pulse-setup.js';
import { registerProgramsWriteTools } from './tools-programs-write.js';
import { registerProjectsWriteTools } from './tools-projects-write.js';
import { createRunner } from './write-run.js';
import { ENTITLEMENT_COLUMNS, registerOrgTools } from './tools-org.js';
import { registerProjectsTools } from './tools-projects.js';
import { registerWmsTools } from './tools-wms.js';

export const VERSION = '0.7.0';

interface Writer {
  readonly label: string;
  readonly scope: string;
  readonly info: () => Promise<TokenInfo>;
}

/**
 * Whether the token may write in an app, with the reason on stderr when not. The read tools work
 * either way, except for a token of another organization: that is a setup mistake that could write to
 * the wrong place, so the server stops.
 */
async function canWriteIn(writer: Writer, org: Org): Promise<boolean> {
  try {
    const info = await writer.info();
    if (info.org.id !== org.id) {
      throw new Error(
        `KITSTAK_MCP_API_TOKEN belongs to ${info.org.name}, but this server reads ${org.name}. Use a token made in ${org.name}.`,
      );
    }
    if (!info.scopes.includes(writer.scope)) {
      console.error(
        `kitstak-mcp: this API token cannot change ${writer.label} data, so there are no ${writer.label} write tools.`,
      );
      return false;
    }
    console.error(
      `kitstak-mcp: ${writer.label} write tools on, as ${info.user.name} (${info.role}), until ${info.expiresAt ?? 'unknown'}`,
    );
    return true;
  } catch (error: unknown) {
    if (!(error instanceof AppApiError)) throw error;
    console.error(`kitstak-mcp: no ${writer.label} write tools. ${error.message}`);
    return false;
  }
}

interface Writers {
  readonly crm: CrmApi | null;
  readonly projects: ProjectsApi | null;
  readonly pulse: PulseApi | null;
  readonly crew: CrewApi | null;
  readonly ledger: LedgerApi | null;
}

async function findWriters(config: Config, org: Org): Promise<Writers> {
  if (!config.apiToken) return { crm: null, projects: null, pulse: null, crew: null, ledger: null };
  const crm = new CrmApi(config.crmUrl, config.apiToken);
  const projects = new ProjectsApi(config.projectsUrl, config.apiToken);
  const pulse = new PulseApi(config.pulseUrl, config.apiToken);
  const crew = new CrewApi(config.crewUrl, config.apiToken);
  const ledger = new LedgerApi(config.ledgerUrl, config.apiToken);
  const [crmOn, projectsOn, pulseOn, crewOn, ledgerOn] = await Promise.all([
    canWriteIn({ label: 'CRM', scope: 'crm:write', info: () => crm.info() }, org),
    canWriteIn({ label: 'Projects', scope: 'projects:write', info: () => projects.info() }, org),
    canWriteIn({ label: 'Pulse', scope: 'pulse:write', info: () => pulse.info() }, org),
    canWriteIn({ label: 'Crew', scope: 'crew:write', info: () => crew.info() }, org),
    canWriteIn({ label: 'Ledger', scope: 'ledger:write', info: () => ledger.info() }, org),
  ]);
  return {
    crm: crmOn ? crm : null,
    projects: projectsOn ? projects : null,
    pulse: pulseOn ? pulse : null,
    crew: crewOn ? crew : null,
    ledger: ledgerOn ? ledger : null,
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const sql = connect(config);
  const org = await resolveOrg(sql, config);
  const readable = await readShared(sql, (tx) => readableApps(tx, org.id));
  if (config.clientCodes.length > 0 && !readable.has('wms')) {
    throw new Error('KITSTAK_MCP_CLIENTS requires a readable WMS warehouse.');
  }
  const tenant = readable.has('wms') ? await resolveTenant(sql, org, config) : null;
  const [crm, projects, canReadUsers, canReadEntitlements] = await Promise.all([
    readable.has('crm') &&
      Promise.all(
        ['crm.boards', 'crm.workspaces', 'crm.groups', 'crm.columns', 'crm.items'].map((t) =>
          canRead(sql, t),
        ),
      ).then((r) => r.every(Boolean)),
    readable.has('projects') &&
      Promise.all(['pm.projects', 'pm.tasks', 'pm.statuses'].map((t) => canRead(sql, t))).then((r) =>
        r.every(Boolean),
      ),
    canReadUserNames(sql),
    // Granted column by column (no Stripe ids), so check the columns org_overview reads.
    canReadColumns(sql, 'core.entitlements', ENTITLEMENT_COLUMNS),
  ]);
  const modules = [tenant && 'wms', crm && 'crm', projects && 'projects'].filter((m): m is string => !!m);
  if (modules.length === 0) {
    throw new Error(
      `No readable KitStak app for "${org.slug}". Check plan, app settings and database grants.`,
    );
  }
  const role = await assertReadOnlyRole(
    sql,
    [
      'core.organization',
      'core.entitlements',
      'core.capability_settings',
      ...(tenant ? [`${tenant.schema}.shipment_orders`, `${tenant.schema}.inventory`] : []),
      'crm.items',
      'crm.boards',
      'pm.tasks',
      'pm.projects',
    ],
    config.allowWriteRole,
  );

  const writers = await findWriters(config, org);
  const writable = [
    writers.crm && 'CRM',
    writers.projects && 'Projects',
    writers.pulse && 'Pulse',
    writers.crew && 'Crew',
    writers.ledger && 'Ledger',
  ].filter((name): name is string => !!name);

  const server = new McpServer(
    { name: 'kitstak', version: VERSION },
    {
      instructions:
        `${writable.length > 0 ? `Read access, and changes in ${writable.join(' and ')},` : 'Read-only access'} to KitStak for ${org.name}: ${modules.join(', ')}. ` +
        'WMS tools (wms_*) cover the warehouse: 3PL customers, orders, inventory, kits and work orders. ' +
        'CRM tools (crm_*) cover boards of leads, contacts, accounts and deals. ' +
        'Projects tools (projects_*) cover projects and tasks. ' +
        (writers.pulse ? 'Pulse tools (pulse_*) cover jobs, hours, costs and revenue. ' : '') +
        (writers.crew ? 'Crew tools (crew_*) cover people and the working schedule. ' : '') +
        (writers.ledger
          ? 'Ledger tools (ledger_*) cover customers, vendors, accounts and invoice drafts; nothing is posted or sent. '
          : '') +
        (writable.length > 0
          ? 'Write tools are dry runs unless dry_run is false: show the person the dry run, and save only after they agree. Check one record before a batch. These tools never delete a record: they cancel, archive or retire it. In the WMS app, a product with no stock and no history can still be deleted from its row menu; otherwise deactivate it.'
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
  const runner = createRunner();
  if (writers.crm) registerCrmWriteTools(server, writers.crm, runner);
  if (writers.projects) {
    registerProjectsWriteTools(server, writers.projects, runner);
    registerProgramsWriteTools(server, writers.projects, runner);
  }
  if (writers.pulse) {
    registerPulseReadTools(server, writers.pulse);
    registerPulseSetupTools(server, writers.pulse, runner);
    registerPulseJobTools(server, writers.pulse, runner);
    registerPulseEntryTools(server, writers.pulse, runner);
    registerPulseImportTools(server, writers.pulse, runner);
  }
  if (writers.crew) {
    registerCrewReadTools(server, writers.crew);
    registerCrewSetupTools(server, writers.crew, runner);
    registerCrewPeopleTools(server, writers.crew, runner);
    registerCrewScheduleTools(server, writers.crew, runner);
    registerCrewImportTools(server, writers.crew, runner);
  }
  if (writers.ledger) {
    registerLedgerReadTools(server, writers.ledger);
    registerLedgerSetupTools(server, writers.ledger, runner);
    registerLedgerPartyTools(server, writers.ledger, runner);
    registerLedgerImportTools(server, writers.ledger, runner);
  }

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
      (writable.length > 0 ? `, writes through the API in ${writable.join(', ')}` : ', read only'),
  );
}

main().catch((error: unknown) => {
  console.error(`kitstak-mcp failed to start: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
