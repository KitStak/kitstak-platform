/*
 * 0022_core_roles: the shared role tables (T-08, PERMISSION_REGISTRY.md decision PR-2).
 *
 * Role templates are read only data shipped in code (@kitstak/permissions). What an organization
 * does with them is per org data, so it lives in rows here:
 *
 * - core.roles: a custom role of one organization in one app (AZ-07), usually a copy of or a
 *   variation on a template (`based_on`). Its label is unique per organization and app, ignoring case.
 * - core.role_permissions: what a custom role holds. `grant` rows are registry permission ids
 *   (`ledger.invoices.write`); `deny` rows are field deny rules (`wms.carrier_cost`, PR-7). The ids
 *   are checked in code against the registry, not here: 544 ids in SQL would be a second registry
 *   to keep in step (section 5.6). The CHECKs below only hold the shape of an id.
 * - core.member_roles: one role a person holds in one app of one organization. It names exactly one
 *   of a template id (`ledger.bookkeeper`) or a custom role. `scopes` says where it applies (PR-6):
 *   an object of scope kind to `"all"` or a list of ids, and an empty list means none. The same
 *   role is held at most once per person, organization and app. A custom role row must belong to
 *   the same organization and app as the assignment (composite foreign key), and a template id
 *   starts with the assignment's app.
 *
 * Rows go with the organization, and with the person when the person is deleted. A trigger on
 * core.member also removes a person's assignments when they leave the organization, like
 * 0008_core_billing_credit.sql does for billing managers, so a role never comes back by itself when
 * the person is invited again. A deactivated member keeps the rows; the reader in
 * src/member-roles.ts returns nothing for them while they are deactivated.
 *
 * Nothing reads these tables yet. Core migrations are run by hand after the merge
 * (docs/DEPLOYMENT.md), so app code that read them now could meet a missing table in production;
 * each app moves in its own later PR. No assignment is written here: the PR-4 backfill of today's
 * roles is a later, reviewed data fix in deploy/data-fixes/.
 *
 * Like every core table: RLS enabled and no policies, so only the owner role used by the app
 * servers reads them. An app's guard role (pulse_app, crew_app, ledger_app) gets its grant and its
 * own org policy in that app's migration when the app starts to read them, as Pulse 0015 did for
 * core.record_links.
 *
 * Safe to run again: every statement is IF NOT EXISTS, OR REPLACE or guarded, like
 * 0018_core_search_pick.sql.
 */
CREATE TABLE IF NOT EXISTS "core"."roles" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"     uuid NOT NULL,
  "app"        text NOT NULL,
  "label"      text NOT NULL,
  "based_on"   text,
  "created_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "roles_app_check" CHECK ("app" IN ('core', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger')),
  CONSTRAINT "roles_label_check" CHECK (char_length(btrim("label")) BETWEEN 1 AND 80 AND "label" = btrim("label")),
  CONSTRAINT "roles_based_on_check" CHECK (
    "based_on" IS NULL OR ("based_on" ~ '^[a-z]+\.[a-z0-9_]+$' AND split_part("based_on", '.', 1) = "app")
  ),
  CONSTRAINT "roles_id_org_app_unique" UNIQUE ("id", "org_id", "app")
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "roles_org_app_label_unique" ON "core"."roles" ("org_id", "app", lower("label"));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "core"."role_permissions" (
  "role_id"    uuid NOT NULL,
  "permission" text NOT NULL,
  "effect"     text NOT NULL DEFAULT 'grant',
  CONSTRAINT "role_permissions_pk" PRIMARY KEY ("role_id", "permission"),
  CONSTRAINT "role_permissions_role_fk" FOREIGN KEY ("role_id") REFERENCES "core"."roles" ("id") ON DELETE CASCADE,
  CONSTRAINT "role_permissions_effect_check" CHECK ("effect" IN ('grant', 'deny')),
  CONSTRAINT "role_permissions_shape_check" CHECK (
    ("effect" = 'grant' AND "permission" ~ '^[a-z]+\.[a-z0-9_]+\.[a-z0-9_]+$')
    OR ("effect" = 'deny' AND "permission" ~ '^[a-z]+\.[a-z0-9_]+$')
  )
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "core"."member_roles" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"     uuid NOT NULL,
  "user_id"    uuid NOT NULL,
  "app"        text NOT NULL,
  "template"   text,
  "role_id"    uuid,
  "scopes"     jsonb NOT NULL DEFAULT '{}'::jsonb,
  "granted_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "member_roles_app_check" CHECK ("app" IN ('core', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger')),
  CONSTRAINT "member_roles_one_role_check" CHECK (("template" IS NULL) <> ("role_id" IS NULL)),
  CONSTRAINT "member_roles_template_check" CHECK (
    "template" IS NULL OR ("template" ~ '^[a-z]+\.[a-z0-9_]+$' AND split_part("template", '.', 1) = "app")
  ),
  CONSTRAINT "member_roles_scopes_check" CHECK (jsonb_typeof("scopes") = 'object'),
  CONSTRAINT "member_roles_role_fk" FOREIGN KEY ("role_id", "org_id", "app")
    REFERENCES "core"."roles" ("id", "org_id", "app") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "member_roles_template_unique" ON "core"."member_roles" ("org_id", "user_id", "app", "template") WHERE "template" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "member_roles_role_unique" ON "core"."member_roles" ("org_id", "user_id", "role_id") WHERE "role_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "member_roles_org_user_idx" ON "core"."member_roles" ("org_id", "user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "member_roles_role_idx" ON "core"."member_roles" ("role_id") WHERE "role_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "core"."roles" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "core"."role_permissions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "core"."member_roles" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('core.organization') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_roles_org_id_fk' AND conrelid = 'core.roles'::regclass) THEN
      ALTER TABLE "core"."roles" ADD CONSTRAINT "core_roles_org_id_fk"
        FOREIGN KEY ("org_id") REFERENCES "core"."organization"("id") ON DELETE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_member_roles_org_id_fk' AND conrelid = 'core.member_roles'::regclass) THEN
      ALTER TABLE "core"."member_roles" ADD CONSTRAINT "core_member_roles_org_id_fk"
        FOREIGN KEY ("org_id") REFERENCES "core"."organization"("id") ON DELETE CASCADE;
    END IF;
  END IF;
  IF to_regclass('core."user"') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_roles_created_by_fk' AND conrelid = 'core.roles'::regclass) THEN
      ALTER TABLE "core"."roles" ADD CONSTRAINT "core_roles_created_by_fk"
        FOREIGN KEY ("created_by") REFERENCES "core"."user"("id") ON DELETE SET NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_member_roles_user_id_fk' AND conrelid = 'core.member_roles'::regclass) THEN
      ALTER TABLE "core"."member_roles" ADD CONSTRAINT "core_member_roles_user_id_fk"
        FOREIGN KEY ("user_id") REFERENCES "core"."user"("id") ON DELETE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_member_roles_granted_by_fk' AND conrelid = 'core.member_roles'::regclass) THEN
      ALTER TABLE "core"."member_roles" ADD CONSTRAINT "core_member_roles_granted_by_fk"
        FOREIGN KEY ("granted_by") REFERENCES "core"."user"("id") ON DELETE SET NULL;
    END IF;
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "core"."member_roles_cleanup"() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "core"."member"
     WHERE "organization_id" = OLD."organization_id" AND "user_id" = OLD."user_id"
  ) THEN
    DELETE FROM "core"."member_roles"
     WHERE "org_id" = OLD."organization_id" AND "user_id" = OLD."user_id";
  END IF;
  RETURN NULL;
END
$fn$;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('core.member') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS "member_roles_cleanup_on_delete" ON "core"."member";
    CREATE TRIGGER "member_roles_cleanup_on_delete"
      AFTER DELETE ON "core"."member"
      FOR EACH ROW EXECUTE FUNCTION "core"."member_roles_cleanup"();
  END IF;
END $$;
