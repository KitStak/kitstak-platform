/**
 * Shapes of the role contract (CONFIGURATION_MATRIX.md section 4, CFG-10). Pure data: no app and no
 * database is read here.
 */

/** The apps of section 4.1. Portal rows are answered on Core and Portal permissions. */
export const ROLE_APPS = ['portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'] as const;
export type RoleApp = (typeof ROLE_APPS)[number];

/** A switch or a link on the person's own row that is on. */
export type RoleSwitch =
  /** Pulse `member_roles.sees_money`. */
  | 'sees_money'
  /** Ledger `member_roles.can_approve_bills`. */
  | 'approves_bills'
  /** Ledger `member_roles.sees_balances`. */
  | 'sees_balances'
  /** Crew: the login is linked to a live person. */
  | 'linked_person'
  /** Projects: the person made the project. */
  | 'project_owner'
  /** Projects: the project is private (the default is visible to the organization). */
  | 'private_project';

/** Who is asking: what the app reads about a person before it decides. */
export interface RoleSubject {
  /** `core.member.role` as stored: one role or a comma list. */
  readonly orgRole: string;
  /**
   * The person's own row in the app, when they have one: the role in `pulse.member_roles`,
   * `crew.member_roles` or `ledger.member_roles`, the WMS profile role (`client` is the seeded Client
   * role on a viewer profile), or the role on the project for a Projects project row.
   */
  readonly appRole?: string;
  /** The app's setting for the role a plain member gets. Left out: none. */
  readonly defaultMemberRole?: string;
  readonly on?: readonly RoleSwitch[];
}

export interface RoleRow {
  /** `<app>/<name>`, unique. */
  readonly id: string;
  readonly app: RoleApp;
  /** Projects only: `project` rows are answered on one project, the others on the workspace. */
  readonly level?: 'org' | 'project';
  /** What the row proves, in the words of section 4.1 or of the negative case it stands for. */
  readonly proves: string;
  /** The negative cases of section 4.3 the row covers (`N-2`, `N-10`). */
  readonly cases?: readonly string[];
  readonly subject: RoleSubject;
  /** Registry ids the app's central check must allow. */
  readonly may: readonly string[];
  /** Registry ids the app's central check must refuse. */
  readonly mayNot: readonly string[];
  /**
   * How many of the ids the app's check can be asked about the subject holds. When it equals
   * `may.length` the row is exact: the subject holds `may` and nothing else.
   */
  readonly holds: number;
}
