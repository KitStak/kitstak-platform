/*
 * 0017_pulse_door_grant: Ledger may call Pulse's month door on a fresh database.
 *
 * Pulse 0018 grants USAGE on schema pulse and EXECUTE on pulse.ledger_set_month to ledger_app, but only
 * when ledger_app already exists. Ledger migrates after Pulse, so on a database built from scratch
 * ledger_app is made later (Ledger 0000) and never gets the grant: closing a month then fails with
 * "permission denied for schema pulse". This gives the same two grants from the Ledger side, when the
 * Pulse function is there. Nothing else changes. Safe to run again.
 */
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledger_app')
     AND to_regprocedure('pulse.ledger_set_month(uuid, uuid, date, boolean, text)') IS NOT NULL THEN
    GRANT USAGE ON SCHEMA "pulse" TO ledger_app;
    GRANT EXECUTE ON FUNCTION "pulse"."ledger_set_month"(uuid, uuid, date, boolean, text) TO ledger_app;
  END IF;
END $$;
