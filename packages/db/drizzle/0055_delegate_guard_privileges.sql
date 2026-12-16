-- Token issuers and billing writers must not need UPDATE on memberships.
-- Restrict the owner-rights write to the two original trigger sources.
-- Check the source before reading NEW, including for any trigger installed
-- while this function still had the default EXECUTE privilege under 0054.
CREATE OR REPLACE FUNCTION core.check_delegate_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_RELID NOT IN ('core.api_tokens'::regclass, 'core.billing_managers'::regclass)
     OR TG_WHEN <> 'BEFORE' OR TG_OP NOT IN ('INSERT','UPDATE') THEN
    RAISE EXCEPTION 'Invalid membership guard source' USING ERRCODE='insufficient_privilege';
  END IF;
  -- Preserve 0054's row-version conflict with a concurrent suspension.
  UPDATE core.member SET created_at=created_at
   WHERE organization_id=NEW.org_id AND user_id=NEW.user_id
     AND role !~* '(^|,)[[:space:]]*deactivated:';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'An active membership is required'
      USING ERRCODE='check_violation', CONSTRAINT='active_delegate_membership';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.check_delegate_membership() FROM PUBLIC;
