/**
 * Who is reading CRM rows from a sibling app, and which records that person may be shown: the CRM
 * board rule (AZ-03, F-137, F-173) for one request. The one copy Projects and Pulse share; each app
 * passes its own permission check and role parser.
 *
 * The inputs are the ones the home page search uses for the same person: their CRM role templates
 * (or their organization role while the CRM does not use Core roles) and the CRM read permissions.
 * A person who holds no CRM read permission is shown no CRM row.
 *
 * The network allow list of the CRM counts here too (F-258): from an address the CRM would turn away, a
 * person is shown no CRM row in any other app.
 *
 * Jobs, automations and integrations act for the organization, not for a person, and keep reading
 * every board, as the CRM does for a caller with no user.
 */
import { sql, type SQL } from 'drizzle-orm';
import { networkAllows, readNetworkPolicy } from '@kitstak/contracts/network-policy';
import { dealFactsMany } from './crm-deal-facts';
import {
  crmBoardViewer,
  crmRead,
  crmVisibleBoards,
  type CrmBoardRole,
  type CrmBoardViewer,
} from './crm-read';
import {
  assignmentsByMember,
  resolveAppAssignments,
  templateAssignment,
  unscopedAssignments,
  usesCoreRoles,
  type RoleAssignment,
} from './member-roles';
import { isUuid, queryRows, sqlUuidList, type Executor } from './programs/executor';

export interface CrmReader {
  readonly orgId: string;
  readonly userId: string;
  readonly actorKind: string;
}

/** Reads the address of the current request. Null when there is none. */
export type ClientAddress = () => Promise<string | null>;

/** Would the CRM let this organization's people in from the address of this request? */
export async function crmNetworkAllows(
  db: Pick<Executor, 'execute'>,
  orgId: string,
  clientIp: ClientAddress,
): Promise<boolean> {
  const [org] = await queryRows<{ metadata: string | null }>(
    db,
    sql`select metadata from core.organization where id = ${orgId}::uuid`,
  );
  // An organization that cannot be read has no list to ask, which is not the same as a list that is off.
  return org !== undefined && allowedFrom(org.metadata, clientIp);
}

async function allowedFrom(metadata: string | null | undefined, clientIp: ClientAddress): Promise<boolean> {
  const policy = readNetworkPolicy(metadata);
  return !policy.enabled || networkAllows(policy, await clientIp());
}

/** A person the CRM shows nothing to. */
const seesNothing = (who: { readonly orgId: string; readonly userId: string }): CrmBoardViewer => ({
  ...who,
  role: 'guest',
  readAll: false,
  boards: false,
  items: false,
  writes: false,
});

export interface CrmViewerParts {
  /** The organization role in a stored member role, or null when it names none. */
  readonly parseOrgRole: (raw: string | null | undefined) => CrmBoardRole | null;
  /** The address of this request (`requestAddress`). Asked only when the allow list is on. */
  readonly clientIp: ClientAddress;
  /** The CRM permission check of the capability registry over these assignments. */
  readonly can: (
    who: {
      readonly kind: 'session';
      readonly orgId: string;
      readonly userId: string;
      readonly assignments: readonly RoleAssignment[];
    },
    permission: string,
  ) => boolean;
}

/** The CRM viewer behind a reader. Throws when the read fails: a failed read is never a grant. */
export async function loadCrmViewer(
  db: Pick<Executor, 'execute'>,
  reader: CrmReader,
  parts: CrmViewerParts,
): Promise<CrmBoardViewer> {
  const { orgId, userId } = reader;
  if (reader.actorKind !== 'user')
    return { orgId, userId, role: 'owner', readAll: true, boards: true, items: true, writes: true };
  // The organization membership, read here: with Core roles the role on the app's own context is the
  // person's role in that app, and the CRM rule goes by the organization role.
  const [row] = await queryRows<{ role: string; metadata: string | null }>(
    db,
    sql`select m.role, o.metadata from core.member m join core.organization o on o.id = m.organization_id
         where m.organization_id = ${orgId} and m.user_id = ${userId} limit 1`,
  );
  if (!(await allowedFrom(row?.metadata, parts.clientIp))) return seesNothing({ orgId, userId });
  const loaded = await resolveAppAssignments(db, { app: 'crm', orgId, userId }, orgRoleGrants(row?.role));
  return viewerOf({ orgId, userId }, row?.role, loaded, parts);
}

/** The CRM templates of an organization role, for an organization that does not use Core roles. */
const orgRoleGrants = (role: string | undefined): RoleAssignment[] =>
  (role ?? '')
    .split(',')
    .map((part) => templateAssignment('crm', 'crm.' + part.trim()))
    .filter((grant) => grant != null);

function viewerOf(
  { orgId, userId }: { readonly orgId: string; readonly userId: string },
  orgRole: string | undefined,
  loaded: readonly RoleAssignment[],
  parts: Omit<CrmViewerParts, 'clientIp'>,
): CrmBoardViewer {
  const membership = parts.parseOrgRole(orgRole);
  if (!membership) return seesNothing({ orgId, userId });
  const who = {
    kind: 'session',
    orgId,
    userId,
    assignments: unscopedAssignments(loaded.filter((grant) => grant.app === 'crm')),
  } as const;
  return crmBoardViewer({
    orgId,
    userId,
    membership,
    coreRoles: usesCoreRoles('crm'),
    assignments: loaded,
    can: (permission) => parts.can(who, permission),
  });
}

/**
 * WHERE fragment for CRM boards (alias `b`) whose items this viewer may be shown. False for a
 * person who does not hold `crm.items.read`.
 */
export const crmVisibleItems = (viewer: CrmBoardViewer): SQL =>
  viewer.items ? crmVisibleBoards(viewer) : sql`false`;

/** Ids among `itemIds` that sit on a board this viewer may be shown. */
export async function visibleCrmItems(
  db: Pick<Executor, 'execute'>,
  viewer: CrmBoardViewer,
  itemIds: readonly string[],
): Promise<Set<string>> {
  const valid = [...new Set(itemIds.filter(isUuid))];
  if (valid.length === 0) return new Set();
  const found = await queryRows<{ id: string }>(
    db,
    sql`select i.id::text as id
          from ${crmRead.items(viewer.orgId)} i join ${crmRead.boards(viewer.orgId)} b on b.id = i.board_id
         where i.org_id = ${viewer.orgId}::uuid and i.id in ${sqlUuidList(valid)} and i.deleted_at is null
           and ${crmVisibleItems(viewer)}`,
  );
  return new Set(found.map((row) => row.id));
}

/**
 * What a sibling app shows in place of the kept name of a CRM record: to a person the CRM would not
 * show the record to, and in a text many people read, such as a notification (OR-126).
 */
export const CRM_RECORD_NAME = 'CRM record';

const CRM_LINK_TYPES: ReadonlySet<string> = new Set(['crm_item', 'crm_deal', 'crm_account']);

/** Is a link of this type a link to a CRM item (a deal or an account)? */
export const isCrmLinkType = (type: string): boolean => CRM_LINK_TYPES.has(type);

/**
 * Who among these people may be shown one CRM record, for a text made for each of them (F-199). Three
 * reads at most, however many people there are. Throws when a read fails: never a grant. Nobody, while
 * the network allow list is on: where each of them will read the text is not known (F-258).
 */
export async function crmRecordReaders(
  db: Pick<Executor, 'execute'>,
  input: { readonly orgId: string; readonly itemId: string; readonly userIds: readonly string[] },
  parts: Omit<CrmViewerParts, 'clientIp'>,
): Promise<Set<string>> {
  const { orgId, itemId } = input;
  const userIds = [...new Set(input.userIds.filter(isUuid))];
  if (userIds.length === 0 || !isUuid(itemId)) return new Set();
  const members = await queryRows<{ user_id: string; role: string; metadata: string | null }>(
    db,
    sql`select m.user_id::text as user_id, m.role, o.metadata
          from core.member m join core.organization o on o.id = m.organization_id
         where m.organization_id = ${orgId}::uuid and m.user_id in ${sqlUuidList(userIds)}`,
  );
  if (readNetworkPolicy(members[0]?.metadata).enabled) return new Set();
  const granted = usesCoreRoles('crm') ? await assignmentsByMember(db, orgId, 'crm') : null;
  const viewers = members
    .map(({ user_id: userId, role }) =>
      viewerOf({ orgId, userId }, role, granted ? (granted.get(userId) ?? []) : orgRoleGrants(role), parts),
    )
    .filter((viewer) => viewer.items);
  if (viewers.length === 0) return new Set();
  const readers = await queryRows<{ user_id: string }>(
    db,
    sql.join(
      viewers.map(
        (viewer) => sql`select ${viewer.userId}::text as user_id
          from ${crmRead.items(orgId)} i join ${crmRead.boards(orgId)} b on b.id = i.board_id
         where i.org_id = ${orgId}::uuid and i.id = ${itemId}::uuid and i.deleted_at is null
           and ${crmVisibleItems(viewer)}`,
      ),
      sql` union all `,
    ),
  );
  return new Set(readers.map((row) => row.user_id));
}

/** The one refusal for a record that is not there and one on a board the person may not see. */
export const CRM_RECORD_UNAVAILABLE = 'That CRM record is not available in this workspace.';

/** Ids among `itemIds` that are live deals (or accounts) on a board this viewer may be shown. */
export async function visibleCrmRecords(
  db: Executor,
  viewer: CrmBoardViewer,
  itemIds: readonly string[],
  kind: 'deal' | 'account',
): Promise<Set<string>> {
  const facts = await dealFactsMany(
    db,
    viewer.orgId,
    itemIds.map((id) => id.trim().toLowerCase()),
  );
  return visibleCrmItems(
    db,
    viewer,
    facts.filter((fact) => fact.boardKind === kind).map((fact) => fact.itemId),
  );
}
