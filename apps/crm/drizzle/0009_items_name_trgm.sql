-- Trigram index on item names for the Portal home page search
-- (apps/portal/src/server/search/sources/crm.ts), which looks for typed text anywhere inside a name
-- (ILIKE '%text%'). The word index of 0001 (items_search_idx) cannot answer that: it finds whole
-- words only. Without this one every search reads every item of the organization.
--
-- pg_trgm may live in any schema (Supabase keeps extensions in "extensions"), so the operator class
-- is looked up, not assumed. Where the extension cannot be installed the index is skipped with a
-- warning: the search still works, slower. Safe to run again.
DO $$
DECLARE
  ops text;
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'pg_trgm is not available (%), search index skipped', SQLERRM;
    RETURN;
  END;
  SELECT quote_ident(n.nspname) || '.gin_trgm_ops' INTO ops
    FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'pg_trgm';
  EXECUTE format('CREATE INDEX IF NOT EXISTS "items_name_trgm_idx" ON "crm"."items" USING gin ("name" %s)', ops);
END $$;
