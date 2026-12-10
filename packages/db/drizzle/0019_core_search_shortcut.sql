/*
 * 0019_core_search_shortcut: which record a person opens after typing a given search.
 *
 * core.search_shortcut: one row per person, organization, typed text (lower case) and link: how
 * often that link was opened after that text, and when last. Typing "acm" (or "acme") then puts the
 * Acme record the person always opens at the top. Private to the person, cleared with "Clear
 * search history", rows idle for 180 days deleted by the Portal, rows go with the organization or
 * the person.
 *
 * Safe to run again: every statement is IF NOT EXISTS or guarded, like 0018_core_search_pick.sql.
 */
CREATE TABLE IF NOT EXISTS "core"."search_shortcut" (
  "org_id"         uuid NOT NULL,
  "user_id"        uuid NOT NULL,
  "query"          text NOT NULL,
  "href"           text NOT NULL,
  "pick_count"     integer NOT NULL DEFAULT 1,
  "last_picked_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "search_shortcut_pk" PRIMARY KEY ("org_id", "user_id", "query", "href"),
  CONSTRAINT "search_shortcut_query_check" CHECK (char_length("query") BETWEEN 1 AND 80),
  CONSTRAINT "search_shortcut_href_check" CHECK (char_length("href") BETWEEN 1 AND 500),
  CONSTRAINT "search_shortcut_count_check" CHECK ("pick_count" >= 1)
);
--> statement-breakpoint
ALTER TABLE "core"."search_shortcut" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('core.organization') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_search_shortcut_org_id_fk' AND conrelid = 'core.search_shortcut'::regclass) THEN
    ALTER TABLE "core"."search_shortcut" ADD CONSTRAINT "core_search_shortcut_org_id_fk"
      FOREIGN KEY ("org_id") REFERENCES "core"."organization"("id") ON DELETE CASCADE;
  END IF;
  IF to_regclass('core."user"') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_search_shortcut_user_id_fk' AND conrelid = 'core.search_shortcut'::regclass) THEN
    ALTER TABLE "core"."search_shortcut" ADD CONSTRAINT "core_search_shortcut_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "core"."user"("id") ON DELETE CASCADE;
  END IF;
END $$;
