-- A suspension anywhere in the comma list invalidates delegated access.
-- Use the existing cleanup functions to preserve the audit and system revoker.
CREATE OR REPLACE TRIGGER api_tokens_revoke_on_member_deactivate
AFTER UPDATE OF role ON core.member FOR EACH ROW
WHEN (NEW.role ~* '(^|,)[[:space:]]*deactivated:')
EXECUTE FUNCTION core.api_tokens_revoke_for_member();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER billing_manager_cleanup_on_deactivate
AFTER UPDATE OF role ON core.member FOR EACH ROW
WHEN (NEW.role ~* '(^|,)[[:space:]]*deactivated:')
EXECUTE FUNCTION core.billing_manager_cleanup();
--> statement-breakpoint
-- Serialize issuance with suspension and removal. Write a new row version,
-- preserving the timestamp and leaving UPDATE OF role triggers untouched.
-- A row lock alone lets a REPEATABLE READ suspension with an earlier
-- snapshot miss a newly committed grant. A conflicting update must retry.
CREATE FUNCTION core.check_delegate_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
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
CREATE TRIGGER require_member_for_token
BEFORE INSERT OR UPDATE OF org_id,user_id ON core.api_tokens
FOR EACH ROW EXECUTE FUNCTION core.check_delegate_membership();
--> statement-breakpoint
CREATE TRIGGER require_member_for_manager
BEFORE INSERT OR UPDATE OF org_id,user_id ON core.billing_managers
FOR EACH ROW EXECUTE FUNCTION core.check_delegate_membership();
--> statement-breakpoint
-- Retire existing grants before reactivation can revive them. Never change
-- the membership itself or infer a replacement role from its contents.
-- Include grants which outlived a removed membership before the new guards.
UPDATE core.api_tokens t SET revoked_at=now()
WHERE t.revoked_at IS NULL AND NOT EXISTS (
  SELECT FROM core.member m WHERE m.organization_id=t.org_id AND m.user_id=t.user_id
    AND m.role !~* '(^|,)[[:space:]]*deactivated:'
);
--> statement-breakpoint
WITH removed AS (
  DELETE FROM core.billing_managers b WHERE NOT EXISTS (
    SELECT FROM core.member m WHERE m.organization_id=b.org_id AND m.user_id=b.user_id
      AND m.role !~* '(^|,)[[:space:]]*deactivated:'
  )
  RETURNING b.org_id,b.user_id
)
INSERT INTO core.billing_audit_log(org_id,actor_label,action,summary,data)
SELECT r.org_id,'KitStak','manager.removed','A person without active membership is no longer a billing manager.',
       jsonb_build_object('userId',r.user_id,'reason',CASE WHEN EXISTS (
         SELECT FROM core.member m WHERE m.organization_id=r.org_id AND m.user_id=r.user_id
       ) THEN 'member_deactivated' ELSE 'member_removed' END)
FROM removed r;
