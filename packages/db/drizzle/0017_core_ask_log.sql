/*
 * 0017_core_ask_log: the questions people ask in the Portal home page box.
 *
 * core.ask_log: one row per question asked: the typed text, the kind of question the rules read it
 * as (null when they knew none), how it ended, and the thumbs up or down, if any. The rows that did
 * not end in an answer are the misses: they say which question to teach the box next.
 *
 * The typed text often holds a customer's name, so the table is read only through the Portal,
 * always for one organization, and rows go with the organization when it is deleted. A person who
 * is deleted keeps their rows without their id. No number of an answer is stored here.
 *
 * Safe to run again: every statement is IF NOT EXISTS or guarded, like 0016_core_search_log.sql.
 */
CREATE TABLE IF NOT EXISTS "core"."ask_log" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"     uuid NOT NULL,
  "user_id"    uuid,
  "question"   text NOT NULL,
  "intent"     text,
  "status"     text NOT NULL,
  "helpful"    boolean,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ask_log_question_check" CHECK (char_length("question") BETWEEN 1 AND 160),
  CONSTRAINT "ask_log_intent_check" CHECK ("intent" IS NULL OR char_length("intent") BETWEEN 1 AND 40),
  CONSTRAINT "ask_log_status_check" CHECK ("status" IN ('answer', 'ambiguous', 'not_found', 'no_access', 'unknown', 'error'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ask_log_org_created_idx" ON "core"."ask_log" ("org_id", "created_at" DESC);
--> statement-breakpoint
ALTER TABLE "core"."ask_log" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('core.organization') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_ask_log_org_id_fk' AND conrelid = 'core.ask_log'::regclass) THEN
    ALTER TABLE "core"."ask_log" ADD CONSTRAINT "core_ask_log_org_id_fk"
      FOREIGN KEY ("org_id") REFERENCES "core"."organization"("id") ON DELETE CASCADE;
  END IF;
  IF to_regclass('core."user"') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'core_ask_log_user_id_fk' AND conrelid = 'core.ask_log'::regclass) THEN
    ALTER TABLE "core"."ask_log" ADD CONSTRAINT "core_ask_log_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "core"."user"("id") ON DELETE SET NULL;
  END IF;
END $$;
