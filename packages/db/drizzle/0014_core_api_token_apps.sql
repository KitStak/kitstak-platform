/*
 * 0014_core_api_token_apps: platform API tokens may name Crew and Ledger (docs/integration/
 * AGENT_WRITE_API.md section 12). Widens the two CHECKs of 0012; every row that was allowed still is.
 * The new CHECKs are added before the old ones go, so a scope is never unchecked.
 *
 * Safe to run again.
 */
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_tokens_scopes_v2_check' AND conrelid = 'core.api_tokens'::regclass) THEN
    ALTER TABLE "core"."api_tokens" ADD CONSTRAINT "api_tokens_scopes_v2_check" CHECK (
      cardinality("scopes") BETWEEN 1 AND 12
      AND "scopes" <@ ARRAY['crm:read','crm:write','projects:read','projects:write','pulse:read','pulse:write','crew:read','crew:write','ledger:read','ledger:write']::text[]
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_token_events_app_v2_check' AND conrelid = 'core.api_token_events'::regclass) THEN
    ALTER TABLE "core"."api_token_events" ADD CONSTRAINT "api_token_events_app_v2_check" CHECK ("app" IN ('crm', 'projects', 'pulse', 'crew', 'ledger'));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "core"."api_tokens" DROP CONSTRAINT IF EXISTS "api_tokens_scopes_check";
--> statement-breakpoint
ALTER TABLE "core"."api_token_events" DROP CONSTRAINT IF EXISTS "api_token_events_app_check";
