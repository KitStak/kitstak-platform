/**
 * What the universal entity panel shows (UX-09, T-25, brief section 11). Plain values only: the server decides
 * which sections a person gets (`resolvePanel` in `@kitstak/capabilities/entity-panel`) and loads them, and the
 * panel draws whatever arrives. It never hides or shows a section by itself, so it holds no access rule.
 */
import { EMPTY_VALUE } from '../text';

export type EntityPanelApp = 'core' | 'crm' | 'wms' | 'projects' | 'pulse' | 'crew' | 'ledger';

export interface EntityPanelFact {
  readonly label: string;
  readonly value: string;
  readonly href?: string;
}

export interface EntityPanelRow {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly href?: string;
}

export interface EntityPanelContent {
  readonly facts: readonly EntityPanelFact[];
  readonly rows?: readonly EntityPanelRow[];
  /** Where the record opens in the section's app. */
  readonly href?: string;
}

export interface EntityPanelAction {
  readonly id: string;
  readonly label: string;
}

export interface EntityPanelSection {
  readonly id: string;
  readonly app: EntityPanelApp;
  readonly title: string;
  /** `read_only` when the contributing app is view only: the section shows, its actions do not. */
  readonly access: 'full' | 'read_only';
  readonly actions: readonly EntityPanelAction[];
  /** Null when the section could not be read. */
  readonly content: EntityPanelContent | null;
}

/** The record the panel is about, as the host already shows it. */
export interface EntityPanelSubject {
  /** "Customer", "Product", "Employee", "Facility", "Vendor" or "Project". */
  readonly kind: string;
  readonly name: string;
  /** "CUST-000142". */
  readonly code?: string;
  /** "Active". */
  readonly status?: string;
}

export const ENTITY_PANEL_APP_LABEL: Readonly<Record<EntityPanelApp, string>> = {
  core: 'KitStak',
  crm: 'CRM',
  wms: 'WMS',
  projects: 'Projects',
  pulse: 'Pulse',
  crew: 'Crew',
  ledger: 'Ledger',
};

export const READ_ONLY_LABEL = 'View only';
export const SECTION_FAILED = 'This section could not be loaded. Try again in a moment.';
export const SECTION_EMPTY = 'Nothing here yet.';
export const PANEL_EMPTY = 'There is nothing to show for this record.';
export const PANEL_FAILED = 'This record could not be loaded. Try again in a moment.';
export const PANEL_LOADING = 'Loading';

/** "CUST-000142 · Customer · Active", leaving out what the host did not give. */
export function subjectLine(subject: EntityPanelSubject): string {
  return [subject.code, subject.kind, subject.status].filter((part) => part && part.trim()).join(' · ');
}

/** A fact with no value reads as the shared empty mark, never as a blank or a dash typed by hand. */
export function factValue(value: string | null | undefined): string {
  return value && value.trim() ? value : EMPTY_VALUE;
}

/** The section to show: the picked one while it is still there, else the first. */
export function activeSection<S extends { readonly id: string }>(
  sections: readonly S[],
  picked: string | null,
): S | null {
  return sections.find((s) => s.id === picked) ?? sections[0] ?? null;
}

/** The actions a section offers: none when read only or unread, and only those the host gave an address. */
export function shownActions(
  section: EntityPanelSection,
  actionHref: ((sectionId: string, actionId: string) => string | undefined) | undefined,
): { readonly id: string; readonly label: string; readonly href: string }[] {
  if (section.access !== 'full' || !section.content || !actionHref) return [];
  return section.actions.flatMap((action) => {
    const href = safeHref(actionHref(section.id, action.id));
    return href ? [{ ...action, href }] : [];
  });
}

/** Arrow keys move along the tabs and wrap; Home and End jump to the ends. */
export function nextTab(count: number, current: number, key: string): number {
  if (count <= 0) return -1;
  if (key === 'ArrowRight') return (current + 1) % count;
  if (key === 'ArrowLeft') return (current - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return current;
}

/**
 * A link the panel may draw: a path inside the app (`/...`) or an http(s) address. Anything else, such as a
 * `javascript:` or `data:` address that reached a stored field, is drawn as plain text.
 */
export function safeHref(href: string | null | undefined): string | undefined {
  if (!href) return undefined;
  // Browsers drop tabs and line breaks before they read an address, so "/\t/host" would read as "//host".
  if (/[\u0000-\u001f\u007f]/.test(href)) return undefined;
  if (href.startsWith('/')) return href.startsWith('//') || href.startsWith('/\\') ? undefined : href;
  return /^https?:\/\//i.test(href) ? href : undefined;
}
