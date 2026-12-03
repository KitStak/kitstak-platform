/*
 * 0016_core_search_log: what people look for in the Portal home page search.
 *
 * core.search_log: one row per finished search (not per keystroke): the typed text, how many
 * records came back, and which row was opened, if any. A row with result_count 0 is a miss. The
 * misses and the picks say what the search should learn next (the fixed question rules of phase 2).
 *
 * The typed text is often a customer's or a person's name, so the table is read only through the
 * Portal, always for one organization, and rows go with the organization when it is deleted. A
 * person who is deleted keeps their rows without their id.
 *
 * Safe to run again: every statement is IF NOT EXISTS or guarded. Foreign keys are guarded on the
 * target tables and named for this table, like 0013_core_api_tokens_fks.sql.
 */
CREATE TABLE IF NOT EXISTS "core"."search_log" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"          uuid NOT NULL,
  "user_id"         uuid,
  "query"           text NOT NULL,
  "result_count"    integer NOT NULL,
  "picked_app"      text,
  "picked_kind"     text,
  "picked_position" integer,
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "search_log_query_check" CHECK (char_length("query") BETWEEN 1 AND 80),
  CONSTRAINT "search_log_result_count_check" CHECK ("result_count" BETWEEN 0 AND 1000),
  CONSTRAINT "search_log_picked_app_check" CHECK ("picked_app" IS NULL OR "picked_app" IN ('portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger')),
  CONSTRAINT "search_log_picked_kind_check" CHECK ("picked_kind" IS NULL OR char_length("picked_kind") BETWEEN 1 AND 40),
  CONSTRAINT "search_log_picked_position_check" CHECK ("picked_position" IS NULL OR "picked_position" BETWEEN 0 AND 100),
  CONSTRAINT "search_log_picked_together_check" CHECK (("picked_app" IS NULL) = ("picked_kind" IS NULL) AND ("picked_app" IS NULL) = ("picked_position" IS NULL))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "search_log_org_created_idx" ON "core"."search_log" ("org_id", "created_at" DESC);
--> statement-breakpoint
ALTER TABLE "core"."search_log" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('core.organization') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_search_log_org_id_fk' AND conrelid = 'core.search_log'::regclass) THEN
    ALTER TABLE "core"."search_log" ADD CONSTRAINT "core_search_log_org_id_fk"
      FOREIGN KEY ("org_id") REFERENCES "core"."organization"("id") ON DELETE CASCADE;
  END IF;
  IF to_regclass('core."user"') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_search_log_user_id_fk' AND conrelid = 'core.search_log'::regclass) THEN
    ALTER TABLE "core"."search_log" ADD CONSTRAINT "core_search_log_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "core"."user"("id") ON DELETE SET NULL;
  END IF;
END $$;
