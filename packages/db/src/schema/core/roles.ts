/**
 * core.roles, core.role_permissions and core.member_roles: the shared role tables of the central permissions
 * (drizzle/0022_core_roles.sql, PERMISSION_REGISTRY.md PR-2). The SQL file is the source of truth; this mirror is
 * for typed reads. Read and write them through `../../member-roles.ts`, which checks ids against the registry and
 * the grant rule (F-110) before it writes. No app reads them yet.
 */
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { coreSchema, createdAt } from '../_shared';
import { organization, user } from './auth';

/**
 * The apps a role is held in: every app of `@kitstak/permissions` by its home app (Portal roles are Core roles).
 * Kept in step with the `roles_app_check` and `member_roles_app_check` constraints by `member-roles.test.ts`.
 */
export const ROLE_APPS = ['core', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'] as const;
export type RoleApp = (typeof ROLE_APPS)[number];

/** A grant is a registry permission id; a deny is a field deny rule (PR-7). */
export const ROLE_EFFECTS = ['grant', 'deny'] as const;
export type RoleEffect = (typeof ROLE_EFFECTS)[number];

/** Where an assignment applies (PR-6): scope kind to `"all"` or a list of ids. An empty list means none. */
export type StoredScopes = Record<string, 'all' | string[]>;

const APP_LIST = sql.raw(ROLE_APPS.map((app) => `'${app}'`).join(', '));

export const roles = coreSchema.table(
  'roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    app: text('app', { enum: ROLE_APPS }).notNull(),
    label: text('label').notNull(),
    /** The template the role was copied from (`ledger.bookkeeper`), if any. */
    basedOn: text('based_on'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'core_roles_org_id_fk',
      columns: [t.orgId],
      foreignColumns: [organization.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'core_roles_created_by_fk',
      columns: [t.createdBy],
      foreignColumns: [user.id],
    }).onDelete('set null'),
    check('roles_app_check', sql`${t.app} IN (${APP_LIST})`),
    check(
      'roles_label_check',
      sql`char_length(btrim(${t.label})) BETWEEN 1 AND 80 AND ${t.label} = btrim(${t.label})`,
    ),
    check(
      'roles_based_on_check',
      sql`${t.basedOn} IS NULL OR (${t.basedOn} ~ '^[a-z]+\\.[a-z0-9_]+$' AND split_part(${t.basedOn}, '.', 1) = ${t.app})`,
    ),
    unique('roles_id_org_app_unique').on(t.id, t.orgId, t.app),
    uniqueIndex('roles_org_app_label_unique').on(t.orgId, t.app, sql`lower(${t.label})`),
  ],
);

export const rolePermissions = coreSchema.table(
  'role_permissions',
  {
    roleId: uuid('role_id').notNull(),
    permission: text('permission').notNull(),
    effect: text('effect', { enum: ROLE_EFFECTS }).notNull().default('grant'),
  },
  (t) => [
    primaryKey({ name: 'role_permissions_pk', columns: [t.roleId, t.permission] }),
    foreignKey({
      name: 'role_permissions_role_fk',
      columns: [t.roleId],
      foreignColumns: [roles.id],
    }).onDelete('cascade'),
    check('role_permissions_effect_check', sql`${t.effect} IN ('grant', 'deny')`),
    check(
      'role_permissions_shape_check',
      sql`(${t.effect} = 'grant' AND ${t.permission} ~ '^[a-z]+\\.[a-z0-9_]+\\.[a-z0-9_]+$') OR (${t.effect} = 'deny' AND ${t.permission} ~ '^[a-z]+\\.[a-z0-9_]+$')`,
    ),
  ],
);

export const memberRoles = coreSchema.table(
  'member_roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    userId: uuid('user_id').notNull(),
    app: text('app', { enum: ROLE_APPS }).notNull(),
    /** A template id (`ledger.bookkeeper`). Exactly one of `template` and `roleId` is set. */
    template: text('template'),
    /** A custom role of the same organization and app. */
    roleId: uuid('role_id'),
    scopes: jsonb('scopes')
      .$type<StoredScopes>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    grantedBy: uuid('granted_by'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'core_member_roles_org_id_fk',
      columns: [t.orgId],
      foreignColumns: [organization.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'core_member_roles_user_id_fk',
      columns: [t.userId],
      foreignColumns: [user.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'core_member_roles_granted_by_fk',
      columns: [t.grantedBy],
      foreignColumns: [user.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'member_roles_role_fk',
      columns: [t.roleId, t.orgId, t.app],
      foreignColumns: [roles.id, roles.orgId, roles.app],
    }).onDelete('cascade'),
    check('member_roles_app_check', sql`${t.app} IN (${APP_LIST})`),
    check('member_roles_one_role_check', sql`(${t.template} IS NULL) <> (${t.roleId} IS NULL)`),
    check(
      'member_roles_template_check',
      sql`${t.template} IS NULL OR (${t.template} ~ '^[a-z]+\\.[a-z0-9_]+$' AND split_part(${t.template}, '.', 1) = ${t.app})`,
    ),
    check('member_roles_scopes_check', sql`jsonb_typeof(${t.scopes}) = 'object'`),
    uniqueIndex('member_roles_template_unique')
      .on(t.orgId, t.userId, t.app, t.template)
      .where(sql`${t.template} IS NOT NULL`),
    uniqueIndex('member_roles_role_unique')
      .on(t.orgId, t.userId, t.roleId)
      .where(sql`${t.roleId} IS NOT NULL`),
    index('member_roles_org_user_idx').on(t.orgId, t.userId),
    index('member_roles_role_idx')
      .on(t.roleId)
      .where(sql`${t.roleId} IS NOT NULL`),
  ],
);

export type Role = typeof roles.$inferSelect;
export type RolePermission = typeof rolePermissions.$inferSelect;
export type MemberRole = typeof memberRoles.$inferSelect;
