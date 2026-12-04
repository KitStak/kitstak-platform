/*
 * 0018_core_search_pick: what each person opens from the Portal home page search.
 *
 * core.search_pick: one row per person, organization and link: how many times it was opened, when
 * last, and the title and kind it had then (so the empty box can list "Recent" without searching).
 * The search ranks a record higher the more often and the more recently its person opened it.
 *
 * Private to the person: read and written only through the Portal, always for the person in the
 * session, never shown to a teammate. The person can clear it ("Clear search history"). Rows not
 * opened for 180 days are deleted by the Portal whenever that person opens another row. Rows go with
 * the organization or the person when either is deleted.
 *
 * Safe to run again: every statement is IF NOT EXISTS or guarded, like 0016_core_search_log.sql.
 */
CREATE TABLE IF NOT EXISTS "core"."search_pick" (
  "org_id"         uuid NOT NULL,
  "user_id"        uuid NOT NULL,
  "href"           text NOT NULL,
  "app"            text NOT NULL,
  "kind"           text NOT NULL,
  "title"          text NOT NULL,
  "subtitle"       text,
  "pick_count"     integer NOT NULL DEFAULT 1,
  "first_picked_at" timestamptz NOT NULL DEFAULT now(),
  "last_picked_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "search_pick_pk" PRIMARY KEY ("org_id", "user_id", "href"),
  CONSTRAINT "search_pick_href_check" CHECK (char_length("href") BETWEEN 1 AND 500),
  CONSTRAINT "search_pick_app_check" CHECK ("app" IN ('portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger')),
  CONSTRAINT "search_pick_kind_check" CHECK (char_length("kind") BETWEEN 1 AND 40),
  CONSTRAINT "search_pick_title_check" CHECK (char_length("title") BETWEEN 1 AND 200),
  CONSTRAINT "search_pick_subtitle_check" CHECK ("subtitle" IS NULL OR char_length("subtitle") <= 200),
  CONSTRAINT "search_pick_count_check" CHECK ("pick_count" >= 1)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "search_pick_user_recent_idx" ON "core"."search_pick" ("org_id", "user_id", "last_picked_at" DESC);
--> statement-breakpoint
ALTER TABLE "core"."search_pick" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('core.organization') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_search_pick_org_id_fk' AND conrelid = 'core.search_pick'::regclass) THEN
    ALTER TABLE "core"."search_pick" ADD CONSTRAINT "core_search_pick_org_id_fk"
      FOREIGN KEY ("org_id") REFERENCES "core"."organization"("id") ON DELETE CASCADE;
  END IF;
  IF to_regclass('core."user"') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_search_pick_user_id_fk' AND conrelid = 'core.search_pick'::regclass) THEN
    ALTER TABLE "core"."search_pick" ADD CONSTRAINT "core_search_pick_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "core"."user"("id") ON DELETE CASCADE;
  END IF;
END $$;
