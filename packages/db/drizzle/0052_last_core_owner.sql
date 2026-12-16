-- Protect the last usable Core owner at commit. Better Auth can delete a
-- membership outside the transaction that ran its permission checks. 0022
-- deletes the associated assignments, including independent owner grants.
-- 0050 retains assignments on suspension, so guard that transition separately.
CREATE FUNCTION core.keep_active_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  tenant uuid;
BEGIN
  IF TG_TABLE_NAME = 'member' THEN
    tenant := OLD.organization_id;
    IF NOT EXISTS (
      SELECT FROM core.member_roles mr
      WHERE mr.org_id=tenant AND mr.user_id=OLD.user_id
        AND mr.app='core' AND mr.template='core.owner'
        AND NOT EXISTS (SELECT FROM jsonb_each(mr.scopes) s WHERE s.value <> '"all"'::jsonb)
    ) THEN RETURN NULL; END IF;
  ELSE
    tenant := OLD.org_id;
    IF EXISTS (SELECT FROM jsonb_each(OLD.scopes) s WHERE s.value <> '"all"'::jsonb)
      THEN RETURN NULL; END IF;
  END IF;

  -- A write, not just a lock: concurrent REPEATABLE READ transactions must
  -- conflict too. At READ COMMITTED the next statement sees the prior winner.
  -- No row during bootstrap, after PR-4 undo or on organization deletion.
  UPDATE core.role_cutover SET app='core' WHERE org_id=tenant AND app='core';
  IF NOT FOUND OR NOT EXISTS (SELECT FROM core.organization WHERE id=tenant)
    THEN RETURN NULL; END IF;

  IF NOT EXISTS (
    SELECT FROM core.member_roles mr
      JOIN core.member m ON m.organization_id=mr.org_id AND m.user_id=mr.user_id
    WHERE mr.org_id=tenant AND mr.app='core' AND mr.template='core.owner'
      AND m.role !~* '(^|,)[[:space:]]*deactivated:'
      AND NOT EXISTS (SELECT FROM jsonb_each(mr.scopes) s WHERE s.value <> '"all"'::jsonb)
  ) THEN
    RAISE EXCEPTION 'An organization must keep at least one active Core owner'
      USING ERRCODE='23514', CONSTRAINT='core_active_owner';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.keep_active_owner() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER keep_active_owner_assignment
AFTER DELETE OR UPDATE OF org_id,user_id,app,template,scopes ON core.member_roles
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (OLD.app='core' AND OLD.template='core.owner')
EXECUTE FUNCTION core.keep_active_owner();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER keep_active_owner_membership
AFTER UPDATE OF role ON core.member
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (OLD.role !~* '(^|,)[[:space:]]*deactivated:' AND NEW.role ~* '(^|,)[[:space:]]*deactivated:')
EXECUTE FUNCTION core.keep_active_owner();
