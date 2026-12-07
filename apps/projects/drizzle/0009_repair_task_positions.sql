-- 0009 repair task positions (fix list F-71).
--
-- A task position is a fractional-indexing key (`@kitstak/db/rank`). Production DUDE holds two
-- top level tasks written outside the app with positions `z00022` and `z00023`. Those are not
-- valid keys: a `z` head asks for an integer part of 27 characters. The rank helper tolerates them
-- since #104, but every reader that hands them to the package directly throws
-- "invalid order key". This rewrites every such position into a valid key with the same sort order.
--
-- The rewrite, per key whose characters are all base 62 and whose head is a letter:
--   * integer part too short: pad it on the right with '0' up to the length the head asks for
--     (`z00023` becomes `z00023` and 21 zeros). '0' is the smallest digit, so the padded key sorts
--     right after the old key and before every valid key that sorted after it.
--   * fractional part ending in '0': drop the trailing zeros. Nothing valid sorts between the two.
-- Under `COLLATE "C"` both keep the order of every row of the project, so lists, boards and new
-- ranks look the same before and after. A key is only rewritten when no other task of the same
-- project holds (or would get) the new key, so no two rows end up tied. Keys of another shape (a
-- digit or symbol head) and keys that would tie are left alone and counted in a NOTICE; the rank
-- helper still places new rows next to them.
--
-- Idempotent: a second run finds no key to rewrite. The helpers live in pg_temp and leave nothing
-- behind.
CREATE FUNCTION pg_temp.ks_int_len(k text) RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN ascii(k) BETWEEN 97 AND 122 THEN ascii(k) - 97 + 2
    WHEN ascii(k) BETWEEN 65 AND 90 THEN 90 - ascii(k) + 2
    ELSE NULL
  END
$$;
--> statement-breakpoint
CREATE FUNCTION pg_temp.ks_rank_ok(k text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT k IS NOT NULL
     AND k <> ('A' || repeat('0', 26))
     AND pg_temp.ks_int_len(k) IS NOT NULL
     AND length(k) >= pg_temp.ks_int_len(k)
     AND (length(k) = pg_temp.ks_int_len(k) OR right(k, 1) <> '0')
$$;
--> statement-breakpoint
CREATE FUNCTION pg_temp.ks_rank_repair(k text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN k !~ '^[0-9A-Za-z]+$' OR pg_temp.ks_int_len(k) IS NULL THEN NULL
    WHEN length(k) < pg_temp.ks_int_len(k) THEN rpad(k, pg_temp.ks_int_len(k), '0')
    ELSE left(k, pg_temp.ks_int_len(k)) || rtrim(substr(k, pg_temp.ks_int_len(k) + 1), '0')
  END
$$;
--> statement-breakpoint
DO $$
DECLARE
  n_fixed integer;
  n_left integer;
BEGIN
  UPDATE pm.tasks t
     SET position = r.fixed
    FROM (
      SELECT b.id, b.project_id, b.fixed, count(*) OVER (PARTITION BY b.project_id, b.fixed) AS same
        FROM (SELECT id, project_id, pg_temp.ks_rank_repair(position) AS fixed FROM pm.tasks WHERE NOT pg_temp.ks_rank_ok(position)) b
       WHERE pg_temp.ks_rank_ok(b.fixed)
    ) r
   WHERE t.id = r.id
     AND r.same = 1
     AND NOT EXISTS (SELECT 1 FROM pm.tasks o WHERE o.project_id = r.project_id AND o.position = r.fixed);
  GET DIAGNOSTICS n_fixed = ROW_COUNT;
  SELECT count(*) INTO n_left FROM pm.tasks t WHERE NOT pg_temp.ks_rank_ok(t.position);
  RAISE NOTICE '0009 repair task positions: % rewritten, % left as they are (another shape, or the new key would tie)', n_fixed, n_left;
END
$$;
--> statement-breakpoint
DROP FUNCTION pg_temp.ks_rank_repair(text);
--> statement-breakpoint
DROP FUNCTION pg_temp.ks_rank_ok(text);
--> statement-breakpoint
DROP FUNCTION pg_temp.ks_int_len(text);
