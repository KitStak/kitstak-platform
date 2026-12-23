/**
 * What the client panel reads from the other apps (UX-09, T-25): the person's roles there, by each app's own
 * rule, and the client's account, projects, balance and profit. Ledger, Projects and Pulse are read through
 * their bridges. CRM has no bridge, so its accounts come from the shared read contract (`crmRead`) under the
 * CRM's own board rule (`crmVisibleBoards`). A role that cannot be read grants nothing. Read only.
 */
import { sql } from 'drizzle-orm';
import { domainAccess } from '@kitstak/capabilities';
import { panelSection, type SectionContent } from '@kitstak/capabilities/entity-panel';
import { crmBoardViewer, crmRead, crmVisibleBoards } from '@kitstak/db/crm-read';
import { resolveAppAssignments, templateAssignment, usesCoreRoles } from '@kitstak/db/member-roles';
import {
  getCustomerBalance,
  ledgerUrls,
  listOpenInvoices,
  resolveLedgerAccess,
} from '@kitstak/ledger-bridge';
import type { RoleAssignment } from '@kitstak/permissions';
import { isSuspendedMembership, unscopedAssignments } from '@kitstak/permissions/effective';
import { projectViewer, type BridgeExecutor } from '@kitstak/pm-bridge';
import { parseOrgRole } from '@kitstak/pm-bridge/permissions';
import { resolvePulseAccess } from '@kitstak/pulse-bridge';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
import { crmAccountUrl, crmUrl } from '@/server/crm/accounts';
import { rowsOf } from '@/server/db/sql';
import { ledgerUrl } from '@/server/ledger/bridge';
import { getClientProjects, type ClientProjectsDto } from '@/server/projects/bridge';
import { getClientPulse } from '@/server/pulse/bridge';

export interface Reader {
  readonly orgId: string;
  readonly userId: string;
}

const bridgeDb = (db: AppDb) => db as unknown as BridgeExecutor;

export function panelReadFailed(what: string, error: unknown): void {
  console.error('[wms] entity panel read failed', what, error);
}

async function orNothing<T>(what: string, nothing: T, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    panelReadFailed(what, error);
    return nothing;
  }
}

const NONE: readonly RoleAssignment[] = [];
const joined = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');
const label = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, ' ');
const day = (iso: string) =>
  new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(iso.slice(0, 10) + 'T00:00:00Z'));
/** Cents as dollars. Ledger sends them as text, so a large balance keeps every cent. */
function dollars(cents: string | number): string {
  const value = BigInt(cents);
  const abs = value < BigInt(0) ? -value : value;
  const text = `$${(abs / BigInt(100)).toLocaleString('en-US')}.${String(abs % BigInt(100)).padStart(2, '0')}`;
  return value < BigInt(0) ? `(${text})` : text;
}
const money = (name: string, cents: string | number | null) =>
  cents === null ? [] : [{ label: name, value: dollars(cents) }];

/* ---------------- CRM ---------------- */

/**
 * The person's CRM roles: their Core role rows when CRM reads them, else the CRM template of their
 * organization membership, as CRM itself decides. A suspended or missing membership grants nothing.
 */
async function crmMember(db: AppDb, who: Reader) {
  const [member] = rowsOf<{ role: string }>(
    await db.execute(
      sql`select role from core.member where organization_id = ${who.orgId}::uuid and user_id = ${who.userId}::uuid limit 1`,
    ),
  );
  const membership = parseOrgRole(member?.role);
  if (!member?.role || isSuspendedMembership(member.role) || !membership) return null;
  const legacy = member.role
    .split(',')
    .flatMap((role) => templateAssignment('crm', 'crm.' + role.trim()) ?? []);
  const roles = await resolveAppAssignments(db as never, { app: 'crm', ...who }, legacy);
  return { membership, roles };
}

export const crmRoles = (db: AppDb, who: Reader) =>
  orNothing('crm roles', NONE, async () => (await crmMember(db, who))?.roles ?? []);

/** The CRM accounts linked to the client, on boards this person can open in the CRM. Null when there is none. */
export async function relationship(
  db: AppDb,
  who: Reader,
  clientId: string,
): Promise<{ readonly content: SectionContent; readonly edit: string } | null> {
  const [installed] = rowsOf<{ ok: boolean }>(
    await db.execute(sql`select to_regclass('crm.customer_links') is not null as ok`),
  );
  if (installed?.ok !== true) return null;
  const member = await crmMember(db, who);
  if (!member) return null;
  const session = {
    kind: 'session',
    ...who,
    assignments: unscopedAssignments(member.roles.filter((grant) => grant.app === 'crm')),
  } as const;
  const viewer = crmBoardViewer({
    ...who,
    membership: member.membership,
    coreRoles: usesCoreRoles('crm'),
    assignments: member.roles,
    can: (permission) => domainAccess('crm', session, permission, { orgId: who.orgId }).allow,
  });
  if (!viewer.items) return null;
  const accounts = rowsOf<{ id: string; board_id: string; name: string; slug: string }>(
    await db.execute(sql`
      select i.id::text as id, i.board_id::text as board_id, i.name, o.slug
        from ${crmRead.customer_links(who.orgId)} l
        join ${crmRead.items(who.orgId)} i on i.id = l.item_id and i.deleted_at is null and i.archived_at is null
        join ${crmRead.boards(who.orgId)} b on b.id = i.board_id and b.archived_at is null
        join core.organization o on o.id = l.org_id
       where l.core_customer_id = ${clientId}::uuid and ${crmVisibleBoards(viewer)}
       order by i.name, i.id
       limit 5`),
  );
  const [first] = accounts;
  if (!first) return null;
  const href = (row: typeof first) => crmAccountUrl(crmUrl(), row.slug, row.board_id, row.id);
  return {
    edit: href(first),
    content: {
      href: href(first),
      facts: [{ label: 'Account', value: first.name }],
      // One account is the fact above. More than one is a list.
      ...(accounts.length > 1
        ? { rows: accounts.map((row) => ({ id: row.id, title: row.name, href: href(row) })) }
        : {}),
    },
  };
}

/* ---------------- Ledger ---------------- */

/** The person's Ledger roles, as Ledger itself decides them. */
export const ledgerRoles = (db: AppDb, who: Reader) =>
  orNothing(
    'ledger roles',
    NONE,
    async () => (await resolveLedgerAccess(bridgeDb(db) as never, who)).assignments,
  );

export const newInvoiceUrl = (clientId: string) =>
  `${ledgerUrl()}/invoices/new?${new URLSearchParams({ customer: clientId }).toString()}`;

/** What the client owes in Ledger, which checks the person again. Null when Ledger hides money from them. */
export async function financials(db: AppDb, who: Reader, clientId: string): Promise<SectionContent | null> {
  const target = { coreCustomerId: clientId };
  const balance = await getCustomerBalance(bridgeDb(db) as never, who, target);
  if (!balance.available) {
    // The bridge answers a failed read in words instead of throwing: the section then says so.
    if (balance.reason === 'error') throw new Error('The Ledger balance could not be read.');
    return null;
  }
  if (balance.moneyHidden) return null;
  const open = await listOpenInvoices(bridgeDb(db) as never, who, { ...target, limit: 5 });
  const urls = ledgerUrls(ledgerUrl());
  return {
    href: urls.customer(clientId),
    facts: [
      ...money('Balance', balance.balanceCents),
      ...money('Past due', balance.pastDueCents),
      { label: 'Open invoices', value: String(balance.openCount) },
    ],
    rows: (open.available && !open.moneyHidden ? open.invoices : []).map((invoice) => ({
      id: invoice.id,
      title: invoice.number,
      detail: joined(
        invoice.balanceCents === null ? null : dollars(invoice.balanceCents),
        invoice.daysPastDue > 0
          ? invoice.daysPastDue === 1
            ? '1 day past due'
            : `${invoice.daysPastDue} days past due`
          : invoice.dueDate && `Due ${day(invoice.dueDate)}`,
      ),
      href: urls.invoice(invoice.number),
    })),
  };
}

/* ---------------- Pulse ---------------- */

/**
 * The person's right to read profit in Pulse. The bridge answers rights, not roles, so a custom Pulse role
 * counts like a template: one grant with exactly what the bridge allows.
 */
export const pulseRoles = (db: AppDb, who: Reader) =>
  orNothing<readonly RoleAssignment[]>('pulse roles', NONE, async () => {
    const access = await resolvePulseAccess(bridgeDb(db) as never, who);
    if (access.canRead === false || !access.seesMoney) return NONE;
    return [
      {
        app: 'pulse',
        role: 'pulse.viewer',
        permissions: ['pulse.workspace.read', panelSection('pulse.customer.profit').permission],
      },
    ];
  });

/** The client's profit, from the read behind the profit strip on the client page. */
export async function profit(db: AppDb, auth: AuthContext, clientId: string): Promise<SectionContent | null> {
  const pulse = await getClientPulse(db, auth, clientId);
  if (!pulse.available || pulse.moneyHidden || !pulse.client) return null;
  const { period } = pulse;
  return {
    href: pulse.client.url,
    facts: [
      ...(period
        ? [
            { label: 'Period', value: `${day(period.from)} to ${day(period.to)}` },
            ...money('Revenue', period.revenueCents),
            ...money('Cost', period.costCents),
            ...money('Profit', period.profitCents),
          ]
        : []),
      { label: 'Open jobs', value: String(pulse.openJobs) },
    ],
    rows: pulse.jobs.map((job) => ({ id: job.id, title: job.name, detail: job.number, href: job.url })),
  };
}

/* ---------------- Projects ---------------- */

export interface ClientProjects {
  /** The client's projects the Projects bridge shows this person. Never an archived one. */
  readonly shown: ClientProjectsDto['projects'];
  readonly roles: readonly RoleAssignment[];
  /** Where a new project for this client starts. */
  readonly create: string;
}

/**
 * The client's projects, from the read behind the projects strip on the client page, and the person's Projects
 * roles: their own, and the section's read on exactly the projects the bridge showed them, since the bridge
 * does not say which project role they hold on each.
 */
export const clientProjects = (
  db: AppDb,
  auth: AuthContext,
  who: Reader,
  client: { readonly id: string; readonly name: string },
): Promise<ClientProjects | null> =>
  orNothing('projects', null, async () => {
    const found = await getClientProjects(db, auth, client.id);
    const viewer = found.available ? await projectViewer(bridgeDb(db), who) : null;
    if (!viewer) return null;
    const shown = found.projects.filter((project) => !project.archived);
    const own = viewer.grants ?? [templateAssignment('projects', 'projects.' + viewer.role)];
    return {
      shown,
      create: `${found.projectsUrl}/projects/new?${new URLSearchParams({ customer: client.id, name: client.name }).toString()}`,
      roles: [
        ...own.flatMap((role) => (role ? [role] : [])),
        ...(shown.length
          ? [
              {
                app: 'projects' as const,
                role: 'projects.project_viewer',
                permissions: [panelSection('projects.customer.projects').permission],
                scopes: { project: shown.map((project) => project.id) },
              },
            ]
          : []),
      ],
    };
  });

/** The projects section: only the rows the resolver allows for this person. */
export function projectsSection(
  shown: ClientProjectsDto['projects'],
  allowsRow: (place: { project: string }) => boolean,
): SectionContent | null {
  const mine = shown.filter((project) => allowsRow({ project: project.id }));
  if (mine.length === 0) return null;
  return {
    facts: [{ label: 'Projects', value: String(mine.length) }],
    rows: mine.slice(0, 8).map((project) => ({
      id: project.id,
      title: project.name,
      detail: joined(project.key, label(project.status)),
      href: project.url,
    })),
  };
}
