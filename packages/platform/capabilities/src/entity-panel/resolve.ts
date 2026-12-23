/**
 * The server resolver of the universal entity panel (UX-09, T-25): which sections one person gets for one record.
 * Deny by default, and nothing here reads data. Every decision goes through `canAccess`, so the organization,
 * the contributing app's plan, its switch, the person's seat, their role, its scope and field denies are checked in
 * the same order as any other request:
 *
 *   - a locked app contributes nothing,
 *   - a view only app contributes read only sections with no action (the T-05 sibling rule),
 *   - a person without the section's permission, or without a seat in its app, does not get the section,
 *   - a record of another organization gets no section.
 *
 * The host passes inputs it loaded on the server for this request: the plan, the switches, the person's role
 * assignments in each app and the record under the session's organization. Never build them from a browser payload.
 */
import { siblingLevel, type ModuleAccess } from '@kitstak/entitlements';
import type { Entitlement, Principal, ResourceRef, RoleAssignment } from '@kitstak/permissions';
import { availability, canAccess, type Actor, type Tenant } from '../index';
import {
  panelSection,
  sectionsFor,
  type EntityType,
  type PanelAction,
  type PanelApp,
  type PanelHost,
  type PanelSectionId,
} from './sections';

type Place = Readonly<Record<string, string | null>>;

export interface PanelRecord {
  /** The organization that owns the record, read from the record itself. */
  readonly orgId: string;
  /**
   * Where the record sits in each contributing app, by scope kind (`{ crew: { site: 'a' } }`). A role limited to
   * places only counts for an app whose place the host names here, so leaving one out hides the section from
   * that role. A role with no scope at all still reads a record with no place, as in `authorize()`, so a host
   * names the place of every record that has one.
   */
  readonly scopes?: Readonly<Partial<Record<PanelApp, Place>>>;
}

export interface ResolvePanelInput {
  readonly tenant: Tenant;
  readonly user: Actor;
  readonly host: PanelHost;
  readonly entity: EntityType;
  readonly record: PanelRecord;
}

export interface ResolvedSection {
  readonly id: PanelSectionId;
  readonly app: PanelApp;
  readonly title: string;
  /** `read_only` when the contributing app, or the integration it shows through, is view only. */
  readonly access: 'full' | 'read_only';
  /** The actions this person may take. Empty when read only. */
  readonly actions: readonly PanelAction[];
  /** Field deny rules of the person in the section's app (`wms.carrier_cost`). The loader drops those fields. */
  readonly denies: readonly string[];
  /**
   * For a section with `rowScopes`: may the person see the row at this place (`{ project: id }`)? Always true for
   * a section decided on the record alone.
   */
  readonly allowsRow: (place: Place) => boolean;
}

const MODULE_ACCESS: Readonly<Record<Entitlement, ModuleAccess>> = {
  full: 'full',
  view_only: 'read_only',
  locked: 'locked',
};

/** A role limited to places says nothing about a record whose place is unknown. */
function placed(assignment: RoleAssignment, place: Place | undefined, skip: readonly string[]): boolean {
  return Object.entries(assignment.scopes ?? {}).every(
    ([kind, value]) =>
      value === 'all' ||
      // A per row kind is checked on each row; an empty list covers no row at all.
      (skip.includes(kind) ? value.length > 0 : (place?.[kind] ?? null) !== null),
  );
}

/** For the visibility of a per row section only: holding the role anywhere shows the section. */
function anywhere(assignment: RoleAssignment, kinds: readonly string[]): RoleAssignment {
  const scopes = { ...assignment.scopes };
  for (const kind of kinds) {
    const value = scopes[kind];
    if (value && value !== 'all') scopes[kind] = 'all';
  }
  return { ...assignment, scopes };
}

function resolveSection(input: ResolvePanelInput, id: PanelSectionId): ResolvedSection | null {
  const { tenant, user, host, record } = input;
  const section = panelSection(id);
  const principal = user.principal;
  const rowKinds = section.rowScopes ?? [];
  const place = record.scopes?.[section.app];

  let level = siblingLevel(
    section.app === 'core' ? 'full' : MODULE_ACCESS[tenant.entitlements[section.app] ?? 'locked'],
    'read',
  );
  if (level === 'off') return null;
  const integration = host === section.app ? undefined : section.integrations?.[host];
  if (integration) {
    const shown = availability(tenant, user.apps, integration);
    if (shown === 'off') return null;
    if (shown === 'read_only') level = 'read_only';
  }

  const mine = (a: RoleAssignment) => a.app === section.app || (section.app === 'core' && a.app === 'portal');
  // An unplaced role grants nothing here, but its field denies still apply (PR-7), so the row stays.
  const held = principal.assignments.map((a) =>
    !mine(a) || placed(a, place, rowKinds) ? a : { ...a, permissions: [] },
  );
  const actor = (assignments: readonly RoleAssignment[]): Actor => ({
    apps: user.apps,
    principal: { ...principal, assignments } as Principal,
  });
  const recordScope = Object.fromEntries(Object.entries(place ?? {}).filter(([k]) => !rowKinds.includes(k)));
  const resource = (scope: Place): ResourceRef =>
    Object.keys(scope).length ? { orgId: record.orgId, scope } : { orgId: record.orgId };

  const seen = canAccess(
    tenant,
    actor(held.map((a) => (mine(a) ? anywhere(a, rowKinds) : a))),
    { permission: section.permission },
    resource(recordScope),
  );
  if (!seen.allow) return null;

  const actions =
    level === 'full'
      ? (section.actions ?? []).filter(
          (a) => canAccess(tenant, actor(held), { permission: a.permission }, resource(recordScope)).allow,
        )
      : [];
  const allowsRow = (row: Place) =>
    rowKinds.length === 0 ||
    canAccess(
      tenant,
      actor(held),
      { permission: section.permission },
      resource({ ...recordScope, ...Object.fromEntries(rowKinds.map((k) => [k, row[k] ?? null])) }),
    ).allow;

  return {
    id,
    app: section.app,
    title: section.title,
    access: level,
    actions,
    denies: seen.denies,
    allowsRow,
  };
}

/** The sections this person gets for this record, in panel order. Empty when nothing may be shown. */
export function resolvePanel(input: ResolvePanelInput): ResolvedSection[] {
  const { tenant, user, record } = input;
  // The panel is a signed in screen. A token or a kiosk never opens it.
  if (user.principal.kind !== 'session' || !user.principal.userId) return [];
  if (!tenant.orgId || tenant.orgId !== user.principal.orgId || record.orgId !== tenant.orgId) return [];
  return sectionsFor(input.entity).flatMap((id) => resolveSection(input, id) ?? []);
}

/** What a section shows. Plain values, so one panel component renders every app's section. */
export interface SectionContent {
  readonly facts: readonly { readonly label: string; readonly value: string; readonly href?: string }[];
  readonly rows?: readonly {
    readonly id: string;
    readonly title: string;
    readonly detail?: string;
    readonly href?: string;
  }[];
  /** Where the record opens in the section's app. */
  readonly href?: string;
}

/** Reads one section through the contributing app's bridge. Null when the app has nothing for the record. */
export type SectionLoader = (section: ResolvedSection) => Promise<SectionContent | null>;

export interface LoadedSection {
  readonly id: PanelSectionId;
  readonly app: PanelApp;
  readonly title: string;
  readonly access: 'full' | 'read_only';
  readonly actions: readonly PanelAction[];
  /** Null when the read failed: the panel says so and the other sections still show. */
  readonly content: SectionContent | null;
}

/**
 * Loads the resolved sections, and only those: a loader never runs for a section the resolver left out. A host
 * with no loader for a section does not show it. A loader that throws leaves the section in place with no content.
 */
export async function loadPanel(
  sections: readonly ResolvedSection[],
  loaders: Readonly<Partial<Record<PanelSectionId, SectionLoader>>>,
  onError?: (id: PanelSectionId, error: unknown) => void,
): Promise<LoadedSection[]> {
  const loaded = await Promise.all(
    sections.map(async (section): Promise<LoadedSection | null> => {
      const loader = Object.hasOwn(loaders, section.id) ? loaders[section.id] : undefined;
      if (!loader) return null;
      const { id, app, title, access, actions } = section;
      try {
        const content = await loader(section);
        return content ? { id, app, title, access, actions, content } : null;
      } catch (error) {
        onError?.(id, error);
        return { id, app, title, access, actions: [], content: null };
      }
    }),
  );
  return loaded.filter((s) => s !== null);
}
